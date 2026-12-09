/* Gráficos da visão geral de frota. */
(function () {
  'use strict';

  const categorias = [
    { id: 'abastecimento', nome: 'Abastecimentos' },
    { id: 'manutencao', nome: 'Manutenções' },
    { id: 'despesa', nome: 'Despesas' }
  ];
  const reais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const escalaReais = new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1
  });
  const porcentagem = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
  const escapar = texto => String(texto).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);

  function valores(custos) {
    return Object.fromEntries(categorias.map(({ id }) => {
      const valor = Number(custos?.[id]);
      return [id, Number.isFinite(valor) && valor > 0 ? valor : 0];
    }));
  }

  function somar(custos, series = categorias) {
    return series.reduce((soma, { id }) => soma + custos[id], 0);
  }

  function unidadeEscala(maximo) {
    const passo = maximo / 4;
    const ordem = Math.pow(10, Math.floor(Math.log10(passo)));
    const multiplicador = [1, 2, 2.5, 5, 10].find(n => n * ordem >= passo);
    return Math.max(0.01, multiplicador * ordem);
  }

  function renderizarBarras(meses, series) {
    if (!series.length) return '<p class="frota-chart-vazio">Selecione uma categoria para ver a evolução.</p>';
    const maximo = Math.max(...meses.map(([, custos]) => somar(custos, series)));
    if (!maximo) return '<p class="frota-chart-vazio">Nenhum custo nas categorias selecionadas.</p>';

    const passo = unidadeEscala(maximo);
    const marcas = Math.ceil(maximo / passo);
    const teto = marcas * passo;
    const eixo = Array.from({ length: marcas + 1 }, (_, indice) => {
      const valor = (marcas - indice) * passo;
      return `<span style="--fc-y:${indice * 100 / marcas}%">${escapar((passo < 1 ? reais : escalaReais).format(valor))}</span>`;
    }).join('');
    const colunas = meses.map(([nome, custos]) => {
      const total = somar(custos, series);
      const linhas = series.map(({ id, nome }) =>
        `<span class="frota-chart-tooltip-linha"><span>${nome}</span><b>${escapar(reais.format(custos[id]))}</b></span>`).join('');
      const segmentos = series.filter(({ id }) => custos[id] > 0).map(({ id }) =>
        `<span class="frota-chart-serie-${id}" style="--fc-fracao:${custos[id] / total * 100}%"></span>`).join('');
      const descricao = `Total ${reais.format(total)}. ` + series.map(({ id, nome }) => `${nome} ${reais.format(custos[id])}.`).join(' ');
      return `<button type="button" class="frota-chart-coluna" data-frota-mes aria-expanded="false">
        <span class="frota-chart-barra" aria-hidden="true">
          <span class="frota-chart-pilha" style="--fc-altura:${total / teto * 100}%">${segmentos}</span>
        </span>
        <span class="frota-chart-mes">${escapar(nome)}</span>
        <span class="frota-chart-leitura">${escapar(descricao)}</span>
        <span class="frota-chart-tooltip" aria-hidden="true">
          <strong>${escapar(nome)}</strong>${linhas}
          <span class="frota-chart-tooltip-total"><span>Total</span><b>${escapar(reais.format(total))}</b></span>
        </span>
      </button>`;
    }).join('');
    return `<div class="frota-chart-barras" style="--fc-grade:${100 / marcas}%;--fc-meses:${meses.length}">
      <div class="frota-chart-escala" aria-hidden="true">${eixo}</div>
      <div class="frota-chart-colunas">${colunas}</div>
    </div>`;
  }

  function evolucao(dadosMes) {
    const meses = dadosMes.map(([nome, custos]) => [String(nome), valores(custos)]);
    if (!meses.some(([, custos]) => somar(custos) > 0)) {
      return '<p class="frota-chart-vazio">Nenhum custo nos meses exibidos.</p>';
    }

    const legenda = categorias.map(({ id, nome }) =>
      `<button type="button" class="frota-chart-filtro" data-frota-serie="${id}" aria-pressed="true">
        <i class="frota-chart-serie-${id}" aria-hidden="true"></i>${nome}
      </button>`).join('');
    return `<div class="frota-chart frota-chart-evolucao" data-frota-evolucao="${escapar(JSON.stringify(meses))}">
      <div class="frota-chart-legenda" role="group" aria-label="Filtrar categorias do gráfico">${legenda}</div>
      <div class="frota-chart-plot">${renderizarBarras(meses, categorias)}</div>
      <p class="frota-chart-privacidade">Valores ocultos</p>
    </div>`;
  }

  function composicao(resumo) {
    const custos = valores(resumo);
    const total = somar(custos);
    if (!total) return '<p class="frota-chart-vazio">Nenhum custo no período selecionado.</p>';

    let inicio = 0;
    const fatias = [];
    const legenda = categorias.map(({ id, nome }) => {
      const proporcao = custos[id] / total;
      if (proporcao > 0) {
        const fim = Math.min(100, inicio + proporcao * 100);
        fatias.push(`var(--fc-${id}) ${inicio}% ${fim}%`);
        inicio = fim;
      }
      return `<li class="frota-chart-composicao-item">
        <i class="frota-chart-serie-${id}" aria-hidden="true"></i><span>${nome}</span>
        <small class="frota-chart-valor">${escapar(porcentagem.format(proporcao))}</small>
        <strong class="frota-chart-valor">${escapar(reais.format(custos[id]))}</strong>
      </li>`;
    }).join('');
    return `<div class="frota-chart frota-chart-composicao">
      <div class="frota-chart-anel">
        <span class="frota-chart-rosca" style="--fc-fatias:${fatias.join(',')}" aria-hidden="true"></span>
        <div class="frota-chart-total"><span>Total</span><strong class="frota-chart-valor">${escapar(reais.format(total))}</strong>
          <span class="frota-chart-privacidade">Oculto</span></div>
      </div>
      <ul class="frota-chart-composicao-legenda" aria-label="Custos por categoria">${legenda}</ul>
    </div>`;
  }

  function montar(pagina) {
    const painel = pagina.querySelector('[data-frota-evolucao]');
    if (!painel || painel.dataset.frotaMontado) return;
    painel.dataset.frotaMontado = '1';
    const meses = JSON.parse(painel.dataset.frotaEvolucao);
    const plot = painel.querySelector('.frota-chart-plot');

    function recolherDica() {
      painel.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
    }

    painel.addEventListener('click', evento => {
      const filtro = evento.target.closest('[data-frota-serie]');
      if (filtro) {
        filtro.setAttribute('aria-pressed', String(filtro.getAttribute('aria-pressed') === 'false'));
        const series = categorias.filter(({ id }) =>
          painel.querySelector(`[data-frota-serie="${id}"]`).getAttribute('aria-pressed') === 'true');
        plot.innerHTML = renderizarBarras(meses, series);
        return;
      }
      const mes = evento.target.closest('[data-frota-mes]');
      if (!mes || document.body.classList.contains('valores-ocultos')) return;
      const abrir = mes.getAttribute('aria-expanded') === 'false';
      recolherDica();
      mes.removeAttribute('data-frota-dica-dispensada');
      if (abrir) mes.setAttribute('aria-expanded', 'true');
    });

    painel.addEventListener('focusout', evento => {
      const mes = evento.target.closest('[data-frota-mes]');
      if (!mes) return;
      mes.removeAttribute('data-frota-dica-dispensada');
      recolherDica();
    });
    painel.addEventListener('pointerover', evento => {
      const mes = evento.target.closest('[data-frota-mes]');
      if (mes && !mes.contains(evento.relatedTarget)) mes.removeAttribute('data-frota-dica-dispensada');
    });
  }

  document.addEventListener('keydown', evento => {
    if (evento.key !== 'Escape' || evento.defaultPrevented || evento.target.closest('dialog[open]')) return;
    const meses = document.querySelectorAll('#page-frota [data-frota-mes]:is(:hover,:focus-visible,[aria-expanded="true"])');
    for (const mes of meses) {
      mes.setAttribute('aria-expanded', 'false');
      mes.setAttribute('data-frota-dica-dispensada', '1');
    }
  });

  window.FrotaGraficos = { evolucao, composicao, montar };
})();
