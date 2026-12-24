# Monta o site de teste: parte sempre dos arquivos publicados e encaixa os centros de custo.
import re, shutil, subprocess, sys
R = '/home/user/movicontrol/'; S = '/tmp/claude-0/s/106695889208/scratchpad/centros/'; O = S + 'site/'
def troca(t, velho, novo, n=1):
    q = t.count(velho)
    if q != n: sys.exit(f'esperava {n}, achei {q}: {velho[:90]!r}')
    return t.replace(velho, novo)
j = open(R + 'contas-pagar.js', encoding='utf8').read()
j = troca(j, "    Info: '<circle cx=\"12\" cy=\"12\" r=\"10\"/>", """    MapPin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    ChevronDown: '<path d="m6 9 6 6 6-6"/>',
    Wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    Info: '<circle cx="12" cy="12" r="10"/>""")
j = troca(j, "['Auditoria', 'ShieldCheck']];", "['Auditoria', 'ShieldCheck'], ...(window.ContasPagarCentros ? [['Centros de custo', 'Layers']] : [])];")
j = troca(j, "const [PAINEL, LANC, AGENDA, KPI, BI, REL, AUD] = ABAS.keys();", "const [PAINEL, LANC, AGENDA, KPI, BI, REL, AUD, CENTRO] = ABAS.keys();")
j = troca(j, "[painel, lancamentos, agendamentos, kpis, bi_, relatorios, auditoria][E.aba]()", "[painel, lancamentos, agendamentos, kpis, bi_, relatorios, auditoria, centros.desenhar][E.aba]()")
# a rosca aceita cor própria e outra janela para abrir
j = troca(j, "  function rosca(gs, rotulo, grande) {", "  function rosca(gs, rotulo, grande, abre = abreLista) {")
j = troca(j, "    const arcos = gs.map((g, i) => { const p = g.valor / total * 100, a = `<circle cx=\"60\" cy=\"60\" r=\"50\" fill=\"none\" stroke=\"${CORES[i % 6]}\"", "    const cor = (g, i) => g.cor || CORES[i % 6], arcos = gs.map((g, i) => { const p = g.valor / total * 100, a = `<circle cx=\"60\" cy=\"60\" r=\"50\" fill=\"none\" stroke=\"${cor(g, i)}\"")
j = troca(j, "      abreLista(g.nome, g.itens, `<i style=\"background:${CORES[i % 6]}\"></i><span>${esc(g.nome)}<small>${din(g.valor)}</small></span><b>${D.pct(g.valor, total)}</b>`, 'cpg-leg-l')", "      abre(g.nome, g.itens, `<i style=\"background:${cor(g, i)}\"></i><span>${esc(g.nome)}<small>${din(g.valor)}</small></span><b>${D.pct(g.valor, total)}</b>`, 'cpg-leg-l')")
j = troca(j, "if (at) at.parentElement.scrollLeft = at.offsetLeft - 24;\n", "if (at) at.parentElement.scrollLeft = at.offsetLeft - 24;\n    for (const b of el.querySelectorAll('.cpg-seg .on')) { const s = b.parentElement; if (b.offsetLeft + b.offsetWidth - s.offsetLeft > s.clientWidth) s.scrollLeft = b.offsetLeft - s.offsetLeft - 40; }\n")
# seleção de várias contas
j = troca(j, "${b('cancelar', 'Cancelar', abertas, 'Só contas em aberto')}", "${b('cancelar', 'Cancelar', abertas, 'Só contas em aberto')}${centros.pode ? b('centro', 'Centro de custo', n > 0, 'Marque uma conta') : ''}")
j = troca(j, "if (v === 'agendar') return agendar(l.map(t => t.id));", "if (v === 'agendar') return agendar(l.map(t => t.id)); if (v === 'centro') return ACOES.ctVarias(l.map(t => t.id));")
# janela da conta
j = troca(j, "      <h3 class=\"cpg-sub\">Histórico</h3><div id=\"cpg-hist\"><p class=\"cpg-nota\">Lendo…</p></div>`, true);\n    historicoDa(t);", "      ${centros.naConta(t)}<h3 class=\"cpg-sub\">Histórico</h3><div id=\"cpg-hist\"><p class=\"cpg-nota\">Lendo…</p></div>`, true);\n    historicoDa(t); if (!centros.pronto()) centros.carregar();")
# histórico: as mudanças de regra e de cadastro também aparecem
j = troca(j, "exclusao: ['Exclusão', 'verm'] };", "exclusao: ['Exclusão', 'verm'], centro_custo: ['Centro de custo', 'azul'] };")
j = troca(j, ".in('modulo', ['Contas a Pagar', 'Livro Diário']).eq('registro_tabela', 'lancamentos')\n", ".in('modulo', ['Contas a Pagar', 'Livro Diário']).in('registro_tabela', ['lancamentos', 'centros_regras', 'centros_areas', 'centros_projetos'])\n")
j = troca(j, ".select('id,usuario_nome,usuario_email,acao,modulo,registro_id,detalhe,created_at').in('modulo'", ".select('id,usuario_nome,usuario_email,acao,modulo,registro_tabela,registro_id,detalhe,created_at').in('modulo'")
j = troca(j, "aud.linhas = (data || []).filter(l => l.modulo === 'Contas a Pagar' || meus.has(String(l.registro_id))).map(l => ({ ...l, titulo: meus.get(String(l.registro_id)) || null,", "aud.linhas = (data || []).map(l => (l.registro_tabela && l.registro_tabela !== 'lancamentos' ? { ...l, registro_id: null } : l)).filter(l => l.modulo === 'Contas a Pagar' || meus.has(String(l.registro_id))).map(l => ({ ...l, titulo: meus.get(String(l.registro_id)) || null,")
# as peças que o arquivo dos centros usa, e os botões dele
j = troca(j, "  function ouvir(el) {\n", """  // centros de custo: outro arquivo, com as peças desta tela
  const contaAberta = () => { const h = jan && jan.open ? /^Conta #(\\d+)$/.exec(jan.querySelector('h2')?.textContent || '') : null; return h ? acha(h[1]) : null; };
  const centros = window.ContasPagarCentros ? { pode: true, ...window.ContasPagarCentros.tela({ E, ic, din, bt, bi, elo, opcoes, sel, procura, caixa, selo, vazio, nota, bola, segmentos, rosca, esc, contas, icone, tomCat, janela, janelaAberta: () => !!(jan && jan.open), fechar, campo, escolhe, formulario, erro, avisa, titulos, acha, podeMudar, baixar, salvaCsv, nomeArq, EXCEL, desenhar,
    leu: () => { if (naTela() && E.aba === CENTRO) desenhar(); const t = contaAberta(); if (t) centros.encheConta(t); } }) } : { pode: false, naConta: () => '', pronto: () => true, vencer() {}, ACOES: {}, MUDA: {}, DIGITA: {}, ENVIA: {} };
  Object.assign(ACOES, centros.ACOES); Object.assign(MUDA, centros.MUDA); Object.assign(DIGITA, centros.DIGITA); Object.assign(ENVIA, centros.ENVIA);
  function ouvir(el) {
""")
j = troca(j, "    aud.mes = ''; desenhar();                                             // o histórico é relido a cada visita", "    aud.mes = ''; centros.vencer(); desenhar();                           // o histórico e os centros são relidos a cada visita")
j = troca(j, "/* Contas a Pagar do MoviOne: a tela (painel, lançamentos, agendamentos, KPIs, BI,\n   relatórios e auditoria). Os números vêm de contas-pagar-dados.js. Gravar é sempre com", "/* Contas a Pagar do MoviOne: a tela (painel, lançamentos, agendamentos, KPIs, BI,\n   relatórios e auditoria; os centros de custo ficam em contas-pagar-centros.js). Os números\n   vêm de contas-pagar-dados.js. Gravar é sempre com")
open(O + 'contas-pagar.js', 'w', encoding='utf8').write(j)
c = open(R + 'contas-pagar.css', encoding='utf8').read()
c = troca(c, "/* telas menores */\n", open(S + 'centros.css', encoding='utf8').read() + "/* telas menores */\n")
c = troca(c, "  .cpg-rel.cpg-dias tr>*:first-child{min-width:104px}}\n", "  .cpg-rel.cpg-dias tr>*:first-child{min-width:104px}\n" + open(S + 'centros-cel.css', encoding='utf8').read() + "}\n")
open(O + 'contas-pagar.css', 'w', encoding='utf8').write(c)
h = open(R + 'index.html', encoding='utf8').read()
h = troca(h, '<script src="/contas-pagar.js" defer></script>', '<script src="/contas-pagar-centros.js" defer></script>\n<script src="/contas-pagar.js" defer></script>')
open(O + 'index.html', 'w', encoding='utf8').write(h)
open(O + 'contas-pagar-centros.js', 'w', encoding='utf8').write(''.join(open(S + f, encoding='utf8').read() for f in ('conta.js', 'tela.js', 'janelas.js')))
for f in ('contas-pagar.js', 'contas-pagar-centros.js'): subprocess.run(['node', '--check', O + f], check=True)
print('montado')
