/* Relatórios da frota em PDF (ficha do veículo e relatório do período), com o jsPDF já carregado no MoviOne.
   A tela monta o conteúdo (títulos, indicadores, seções e tabelas); aqui fica só o desenho da página. */
(function () {
  'use strict';

  const M = 14, LARGURA = 210, ALTURA = 297, UTIL = LARGURA - M * 2;
  const COR = { tinta: [27, 36, 65], suave: [88, 103, 131], linha: [220, 226, 239], fundo: [243, 245, 251], marca: [72, 67, 185] };

  // As fontes padrão do PDF só têm o alfabeto latino: troca o que não existe nelas.
  const limpar = valor => String(valor ?? '').replace(/ | /g, ' ').replace(/≈/g, '~').replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '').trim();

  function gerar(spec) {
    if (!window.jspdf?.jsPDF) throw new Error('O gerador de PDF não carregou. Recarregue a página e tente de novo.');
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
    let y = M;

    const fonte = (tamanho, estilo = 'normal', cor = COR.tinta) => { doc.setFont('helvetica', estilo); doc.setFontSize(tamanho); doc.setTextColor(...cor); };
    const espaco = altura => { if (y + altura > ALTURA - 16) { doc.addPage(); y = M; } };

    // cabeçalho
    doc.setFillColor(...COR.marca); doc.rect(0, 0, LARGURA, 4, 'F');
    y = 14;
    fonte(8, 'bold', COR.suave); doc.text(limpar(spec.marca || 'MOVIONE · GESTÃO DE FROTA'), M, y);
    fonte(8, 'normal', COR.suave); doc.text(limpar('Gerado em ' + new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })), LARGURA - M, y, { align: 'right' });
    y += 8;
    fonte(17, 'bold'); doc.text(limpar(spec.titulo), M, y); y += 6;
    if (spec.subtitulo) { fonte(9.5, 'normal', COR.suave); doc.splitTextToSize(limpar(spec.subtitulo), UTIL).forEach(l => { doc.text(l, M, y); y += 4.5; }); }
    y += 3;

    // indicadores em caixas
    const kpis = (spec.kpis || []).filter(Boolean);
    if (kpis.length) {
      const porLinha = Math.min(4, kpis.length), gap = 3, w = (UTIL - gap * (porLinha - 1)) / porLinha, h = 18;
      kpis.forEach((k, i) => {
        if (i % porLinha === 0) { espaco(h + 3); if (i) y += h + gap; }
        const x = M + (i % porLinha) * (w + gap);
        doc.setFillColor(...COR.fundo); doc.setDrawColor(...COR.linha); doc.roundedRect(x, y, w, h, 2, 2, 'FD');
        fonte(7.5, 'normal', COR.suave); doc.text(limpar(k[0]).toUpperCase(), x + 3, y + 5);
        fonte(12, 'bold'); doc.text(doc.splitTextToSize(limpar(k[1]), w - 6)[0] || '', x + 3, y + 11.5);
        if (k[2]) { fonte(7, 'normal', COR.suave); doc.text(doc.splitTextToSize(limpar(k[2]), w - 6)[0] || '', x + 3, y + 15.5); }
      });
      y += h + 6;
    }

    for (const secao of spec.secoes || []) {
      if (!secao) continue;
      espaco(16);
      fonte(11, 'bold'); doc.text(limpar(secao.titulo), M, y); y += 2;
      doc.setDrawColor(...COR.linha); doc.line(M, y, LARGURA - M, y); y += 5;
      if (secao.texto) {
        fonte(9, 'normal', COR.suave);
        doc.splitTextToSize(limpar(secao.texto), UTIL).forEach(l => { espaco(5); doc.text(l, M, y); y += 4.5; });
        y += 2;
      }
      if (secao.pares) {
        const pares = secao.pares.filter(([, v]) => v != null && v !== '');
        const colW = UTIL / 2;
        for (let i = 0; i < pares.length; i += 2) {
          const linhas = pares.slice(i, i + 2).map(([r, v]) => doc.splitTextToSize(limpar(v), colW - 4));
          const h = 4 + Math.max(...linhas.map(l => l.length)) * 4.2;
          espaco(h + 1);
          pares.slice(i, i + 2).forEach(([rotulo], j) => {
            const x = M + j * colW;
            fonte(7.5, 'normal', COR.suave); doc.text(limpar(rotulo), x, y);
            fonte(9.5, 'normal'); doc.text(linhas[j], x, y + 4.2);
          });
          y += h + 1.5;
        }
        y += 1;
      }
      if (secao.tabela) tabela(secao.tabela);
      if (secao.vazio && !secao.tabela?.linhas?.length && !secao.pares?.length) {
        fonte(9, 'italic', COR.suave); doc.text(limpar(secao.vazio), M, y); y += 6;
      }
      y += 3;
    }

    function tabela({ cab, linhas, larguras, alinhar = [] }) {
      if (!linhas.length) return;
      const pesos = larguras || cab.map(() => 1);
      const soma = pesos.reduce((a, b) => a + b, 0);
      const ws = pesos.map(p => UTIL * p / soma);
      const celula = (texto, i, negrito, cy) => {
        const x = M + ws.slice(0, i).reduce((a, b) => a + b, 0);
        const linhasTexto = doc.splitTextToSize(limpar(texto), ws[i] - 3);
        const direita = alinhar[i] === 'direita';
        linhasTexto.forEach((l, k) => doc.text(l, direita ? x + ws[i] - 1.5 : x + 1.5, cy + k * 3.8, direita ? { align: 'right' } : undefined));
        return linhasTexto.length;
      };
      const desenharCab = () => {
        doc.setFillColor(...COR.fundo); doc.rect(M, y - 4, UTIL, 7, 'F');
        fonte(7.5, 'bold', COR.suave); cab.forEach((c, i) => celula(String(c).toUpperCase(), i, true, y));
        y += 6;
      };
      espaco(14); desenharCab();
      linhas.forEach((linha, n) => {
        const altura = Math.max(...linha.map((c, i) => doc.splitTextToSize(limpar(c), ws[i] - 3).length)) * 3.8 + 2.4;
        if (y + altura > ALTURA - 16) { doc.addPage(); y = M + 4; desenharCab(); }
        if (n % 2 === 1) { doc.setFillColor(250, 251, 254); doc.rect(M, y - 3.6, UTIL, altura, 'F'); }
        fonte(8.5, linha.negrito ? 'bold' : 'normal'); linha.forEach((c, i) => celula(c, i, false, y));
        y += altura;
      });
      doc.setDrawColor(...COR.linha); doc.line(M, y - 2, LARGURA - M, y - 2);
      y += 3;
    }

    // rodapé com páginas
    const total = doc.getNumberOfPages();
    for (let i = 1; i <= total; i++) {
      doc.setPage(i);
      fonte(7.5, 'normal', COR.suave);
      doc.text(limpar(spec.rodape || 'MoviOne · Gestão de frota'), M, ALTURA - 8);
      doc.text(`Página ${i} de ${total}`, LARGURA - M, ALTURA - 8, { align: 'right' });
    }
    doc.save(spec.arquivo || 'frota.pdf');
    return { paginas: total };
  }

  window.FrotaPDF = { gerar, limpar };
})();
