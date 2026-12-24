# Encaixa o módulo novo de Contas a Pagar no index.html do MoviOne (python3 -I encaixar.py entrada saida)
import sys
ent, sai = sys.argv[1:3]
s = open(ent, encoding='utf-8').read()
def troca(a, b, n=1):
    global s
    assert s.count(a) == n, (s.count(a), a[:120])
    s = s.replace(a, b)
# 1) arquivos do módulo
a = '<script src="/frota.js" defer></script>\n'
troca(a, a + '<link rel="stylesheet" href="/contas-pagar.css">\n<script src="/contas-pagar-dados.js" defer></script>\n<script src="/contas-pagar.js" defer></script>\n')
# 2) menu: um item para cada
troca('''    <button class="nav-item" data-page="contas" data-tooltip="Contas a Pagar/Receber" onclick="navTo('contas',this)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      <span class="nav-label">Contas a Pagar/Receber</span>
      <span class="nav-badge" id="nb-contas">0</span>
    </button>
''', '''    <button class="nav-item" data-page="pagar" data-tooltip="Contas a Pagar" onclick="navTo('pagar',this)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>
      <span class="nav-label">Contas a Pagar</span>
      <span class="nav-badge" id="nb-contas">0</span>
    </button>
    <button class="nav-item" data-page="contas" data-tooltip="Contas a Receber" onclick="navTo('contas',this)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 7v10"/><path d="m8 13 4 4 4-4"/></svg>
      <span class="nav-label">Contas a Receber</span>
    </button>
''')
# 3) a página
troca('    <div class="page" id="page-contas">\n', '    <div class="page" id="page-pagar"><div id="cpg" class="cpg"></div></div>\n    <div class="page" id="page-contas">\n')
troca("  contas:{title:'Contas a Pagar / Receber',sub:'Gestão de vencimentos e previsões'},\n", "  pagar:{title:'Contas a Pagar',sub:'Vencimentos, pagamentos e previsão do caixa'},\n  contas:{title:'Contas a Receber',sub:'Vencimentos e recebimentos'},\n")
# 4) abrir e atualizar junto com o resto
troca("  const renders={metricas:renderMetricas,", "  const renders={pagar:()=>window.ContasPagar?.abrir(),metricas:renderMetricas,")
troca("  const renders = {\n    painel:renderPainel,", "  const renders = {\n    pagar:()=>window.ContasPagar?.redesenhar(),\n    painel:renderPainel,")
troca("  if(typeof renderContas==='function')   try{ renderContas(); }catch(e){}\n", "  if(typeof renderContas==='function')   try{ renderContas(); }catch(e){}\n  try{ window.ContasPagar?.redesenhar(); }catch(e){}\n")
troca("if(active){const renders={intel:renderIntel,", "if(active){const renders={pagar:()=>window.ContasPagar?.redesenhar(),intel:renderIntel,", 4)
# 5) campos novos (vazios nas contas que já existem)
troca("      conciliado_fitid: l.conciliadoFitid || null,\n    }),", "      conciliado_fitid: l.conciliadoFitid || null,\n      agendado_para: l.agendadoPara || null,\n      forma_pagamento: l.formaPagamento || null,\n      documento: l.documento || null,\n      aprovacao: l.aprovacao || null,\n    }),")
troca("      conciliadoFitid: r.conciliado_fitid,\n    }),", "      conciliadoFitid: r.conciliado_fitid,\n      agendadoPara: r.agendado_para,\n      formaPagamento: r.forma_pagamento,\n      documento: r.documento,\n      aprovacao: r.aprovacao,\n    }),")
# 6) a página antiga fica só com o a receber
troca("let _ctActiveTab='pagar';", "let _ctActiveTab='receber';")
troca('      <div class="ctx-switch-bar">\n        <div class="ctx-switch">', '      <div class="ctx-switch-bar">\n        <div class="ctx-switch" style="display:none">')
troca('      <div id="ctx-page-pagar">', '      <div id="ctx-page-pagar" style="display:none">')
troca('      <div id="ctx-page-receber" style="display:none">', '      <div id="ctx-page-receber">')
# 7) permissões: quem tem o módulo de hoje fica com os dois
troca("['contas','Contas a Pagar/Receber']", "['pagar','Contas a Pagar'],['contas','Contas a Receber']")
troca("const TELAS_FINANCEIRAS = ['painel','diario','fluxo','contas',", "const TELAS_FINANCEIRAS = ['painel','diario','fluxo','pagar','contas',")
# 8) no celular, as tabelas deste módulo têm o cartão próprio delas
troca("const fora='.dre,.plan,.mdre,.mtr-tab,.ts-tbl,.cmp-mat';", "const fora='.dre,.plan,.mdre,.mtr-tab,.ts-tbl,.cmp-mat,.cpg-tab';")
# 9) menu fechado no celular não faz mais sombra na borda da tela
troca("transform:translateX(-102%);transition:transform .24s ease;box-shadow:0 0 40px rgba(0,0,0,.45)}\n  body.menu-cel-aberto .sidebar{transform:none}", "transform:translateX(-102%);transition:transform .24s ease}\n  body.menu-cel-aberto .sidebar{transform:none;box-shadow:0 0 40px rgba(0,0,0,.45)}")
troca('          <button class="btn" id="btn-fin-lembrete" onclick="finAbrir()" title="Lembrete de contas a pagar no WhatsApp">🔔 Lembrete</button>\n          <button class="btn" id="btn-ixc-pagar" onclick="ixpAbrir()" title="Contas a pagar no IXC: títulos nos dois sistemas, de-para do plano e contas bancárias">⇄ IXC</button>\n', '')
troca('          <table class="ctx-table" id="ctx-table-pagar">', '          <table class="ctx-table" id="ctx-table-pagar" style="display:none">')
troca('          <table class="ctx-table" id="ctx-table-receber" style="display:none">', '          <table class="ctx-table" id="ctx-table-receber">')
troca('        <div class="ctx-rodape" id="ctx-rodape-pagar">', '        <div class="ctx-rodape" id="ctx-rodape-pagar" style="display:none">')
troca('        <div class="ctx-rodape" id="ctx-rodape-receber" style="display:none">', '        <div class="ctx-rodape" id="ctx-rodape-receber">')
troca("""  else if(page==='contas') tr.innerHTML=btnTema+btnOcultar+'<button class="btn btn-primary" onclick="abrirModalLancamento()\"""", """  else if(page==='contas') tr.innerHTML=btnTema+btnOcultar+'<button class="btn btn-primary" onclick="abrirModalLancamento(\\'receber\\')\"""")
# 10) quem apontava para "contas" querendo o a pagar
for cls, oque in [('km-pago','Pagos'), ('km-apagar','Em aberto'), ('km-apagar-hoje','Vencem hoje'), ('km-apagar-sem','A vencer')]:
    i = s.index("    kmCard('" + cls + "',"); f = s.index('\n', i); linha = s[i:f]
    assert linha.count('"navTo(\'contas\',null)"') == 1, linha
    mes = "'${prefMes}'" if cls in ('km-pago','km-apagar') else "'${hStr.slice(0,7)}'" if cls == 'km-apagar-hoje' else "'${psIStr.slice(0,7)}'"
    s = s[:i] + linha.replace('"navTo(\'contas\',null)"', "`ContasPagar.ver('" + oque + "'," + mes + ")`") + s[f:]
troca("lancamento:['diario','contas'], contas:['contas'],", "lancamento:['diario','pagar','contas'], contas:['pagar'],")
troca("  if(!podeTela('contas')){ hubSelo('movione',''); return; }", "  if(!podeTela('pagar')){ hubSelo('movione',''); return; }")
troca("  const pode=!document.body.classList.contains('perfil-visualizador') && podeEditarTela('contas');", "  const pode=!document.body.classList.contains('perfil-visualizador') && podeEditarTela('pagar');")
troca("""onclick="hubFechar('contas')">Ver todas as contas a pagar""", """onclick="hubFechar('pagar')">Ver todas as contas a pagar""")
troca("""onclick="fecharModal('modal-cmp-entdet');navTo('contas')">Abrir Contas a Pagar""", """onclick="fecharModal('modal-cmp-entdet');navTo('pagar')">Abrir Contas a Pagar""")
troca("""class="ebi-kpi" onclick="navTo('contas')"><div class="k-rot">Contas a pagar das compras""", """class="ebi-kpi" onclick="navTo('pagar')"><div class="k-rot">Contas a pagar das compras""")
troca("""acao:['Abrir Contas a Pagar',"navTo('contas')"]""", """acao:['Abrir Contas a Pagar',"navTo('pagar')"]""")
troca("""<button class="btn" type="button" onclick="navTo('contas')">Abrir Contas a Pagar""", """<button class="btn" type="button" onclick="navTo('pagar')">Abrir Contas a Pagar""")
troca("const ixpPode = () => !!(_ixp.d && _ixp.d.pode_editar) && podeEditarTela('contas');", "const ixpPode = () => !!(_ixp.d && _ixp.d.pode_editar) && podeEditarTela('pagar');")
troca("  const pode = !!e.pode_editar && podeEditarTela('contas');", "  const pode = !!e.pode_editar && podeEditarTela('pagar');")
# o número do menu passa a contar só o que é a pagar
troca("  const abertos=lc.filter(l=>l.status==='A Pagar'||l.status==='A Receber').length;", "  const abertos=lc.filter(l=>l.status==='A Pagar').length;")
# 11) forma de pagamento e documento: ao pagar e ao lançar
FORMAS = ''.join('<option>%s</option>' % f for f in ['Pix','Boleto','Transferência','Débito automático','Cartão','Dinheiro'])
troca("""              <select id="mq-conta" style="width:100%"></select>
            </div>
""", """              <select id="mq-conta" style="width:100%"></select>
            </div>
            <div class="form-group full" id="mq-forma-g" style="display:none">
              <label class="form-label">Forma de pagamento</label>
              <select id="mq-forma" style="width:100%"><option value="">Não informada</option>""" + FORMAS + """</select>
            </div>
""")
troca("  document.getElementById('mq-title').textContent='Confirmar Recebimento';\n", "  document.getElementById('mq-title').textContent='Confirmar Recebimento';\n  document.getElementById('mq-forma-g').style.display='none';\n")
troca("  document.getElementById('mq-title').textContent='Quitar Conta a Pagar';\n", "  document.getElementById('mq-title').textContent='Quitar Conta a Pagar';\n  document.getElementById('mq-forma-g').style.display='';\n  document.getElementById('mq-forma').value=l.formaPagamento||'';\n")
troca("  const isRec=_quitarTipo==='receber';\n  const aberto=isRec?(l.aReceber||0):(l.aPagar||0);\n", "  const isRec=_quitarTipo==='receber';\n  const forma=isRec?null:(document.getElementById('mq-forma').value||null);\n  const aberto=isRec?(l.aReceber||0):(l.aPagar||0);\n")
troca("      dataEfetivacao:dataEfet,\n      // texto puro: histórico é DADO, vai para CSV, auditoria e busca\n", "      dataEfetivacao:dataEfet, formaPagamento:forma,\n      // texto puro: histórico é DADO, vai para CSV, auditoria e busca\n")
troca("valorLiquido:-valor,dataEfetivacao:dataEfet,conta:contaNome,contaId:contaId,parcial:false,valorTotalTitulo:totalOrig,jaQuitado:null};", "valorLiquido:-valor,dataEfetivacao:dataEfet,conta:contaNome,contaId:contaId,formaPagamento:forma,parcial:false,valorTotalTitulo:totalOrig,jaQuitado:null};")
a = """<select id="l-conta" style="width:100%" onchange="atualizarResumoLanc()"></select></div>
"""
troca(a, a + """          <div class="form-group" id="lg-forma" style="display:none"><label class="form-label">Forma de pagamento</label><select id="l-forma" style="width:100%"><option value="">Não informada</option>""" + FORMAS + """</select></div>
          <div class="form-group" id="lg-doc" style="display:none"><label class="form-label">Nº do documento</label><input type="text" id="l-doc" maxlength="60" placeholder="Boleto, nota…" style="width:100%"></div>
""")
troca("  ['lg-for','lg-ap','lg-pag'].forEach(", "  ['lg-for','lg-ap','lg-pag','lg-forma','lg-doc'].forEach(")
troca("      document.getElementById('l-cheque').value=l.cheque||'';\n", "      document.getElementById('l-cheque').value=l.cheque||'';\n      document.getElementById('l-forma').value=l.formaPagamento||'';\n      document.getElementById('l-doc').value=l.documento||'';\n")
troca("    ['l-cliente','l-fornecedor','l-hist','l-cheque'].forEach(", "    ['l-cliente','l-fornecedor','l-hist','l-cheque','l-forma','l-doc'].forEach(")
troca("    historico:document.getElementById('l-hist').value,\n  };\n\n  const lc=gd('sf_lancamentos');\n", "    historico:document.getElementById('l-hist').value,\n    ...(isRec?{}:{formaPagamento:document.getElementById('l-forma').value||null, documento:document.getElementById('l-doc').value.trim()||null}),\n  };\n\n  const lc=gd('sf_lancamentos');\n")
# 12) auditoria: texto puro (sem o código da cor) e com o número da conta criada
troca("  const msg = `Estornar este ${isRec?'recebimento':'pagamento'} de ${brl(valor,true)}?\\n\\n`", "  const msg = `Estornar este ${isRec?'recebimento':'pagamento'} de ${brlTxt(valor)}?\\n\\n`")
import re
linhas = s.split('\n'); n = 0
for k, l in enumerate(linhas):
    if 'registrarAuditoria(' in l and 'brl(' in l or l.strip().startswith('`${brl(valor,true)} estornado na conta original'):
        l2 = re.sub(r"\bbrl\(((?:[^()]|\([^()]*\))*),true\)", r"brlTxt(\1)", l)
        assert 'brl(' not in l2, l2
        if l2 != l: linhas[k] = l2; n += 1
s = '\n'.join(linhas); print('auditoria sem código:', n)
a = "async function sbSelectAll(table, orderCol='id'){"
troca(a, """// Conta nova: o número nasce no banco. Espera a gravação para o histórico apontar para ela.
async function auditarCriacao(item, acao, modulo, detalhe){
  for(let i=0;i<300 && item.id==null;i++) await new Promise(r=>setTimeout(r,200));
  if(item.id!=null) registrarAuditoria(acao, modulo, 'lancamentos', item.id, detalhe);   // sem número, não gravou
}

""" + a)
troca("    registrarAuditoria('criacao_parcelada', isRec?'Contas a Receber':'Contas a Pagar', 'lancamentos', null, ", "    auditarCriacao(lc[lc.length-nParc], 'criacao_parcelada', isRec?'Contas a Receber':'Contas a Pagar', ")
troca("    registrarAuditoria('criacao_recorrente', isRec?'Contas a Receber':'Contas a Pagar', 'lancamentos', null, ", "    auditarCriacao(lc[lc.length-nRec], 'criacao_recorrente', isRec?'Contas a Receber':'Contas a Pagar', ")
troca("  registrarAuditoria('criacao', isRec?'Contas a Receber':'Contas a Pagar', 'lancamentos', null, (item.historico||item.cliente||item.fornecedor||'')+' — '+brlTxt(Math.abs(liquido)));", "  auditarCriacao(item, 'criacao', isRec?'Contas a Receber':'Contas a Pagar', (item.historico||item.cliente||item.fornecedor||'')+' — '+brlTxt(Math.abs(liquido)||aR||aP));")
# 13) conta estornada volta sem o dia agendado antigo
troca("    dataEfetivacao: null,\n    valorLiquido: 0,\n  };\n  if(isRec){ novo.status='A Receber';", "    dataEfetivacao: null,\n    valorLiquido: 0,\n    agendadoPara: null,\n  };\n  if(isRec){ novo.status='A Receber';")
# 14) no A Receber, "Atrasados" e o ranking passam a falar só do que é a receber
troca("  _mirror('kpi2-atrasados', brl(totAtrasados,true));\n  _mirrorTxt('kpi2-atrasados-qtd', kpiAtrasados.length+' título'+(kpiAtrasados.length!==1?'s':''));", "  const recAtrasados=kpiAtrasados.filter(l=>l.status==='A Receber');\n  _mirror('kpi2-atrasados', brl(recAtrasados.reduce((s,l)=>s+(l.aReceber||0),0),true));\n  _mirrorTxt('kpi2-atrasados-qtd', recAtrasados.length+' título'+(recAtrasados.length!==1?'s':''));")
troca("""          <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px">
            <div class="ct-mgmt-card">
              <div class="ct-mgmt-title">📌 Maiores Credores</div>""", """          <div style="margin-bottom:14px">
            <div class="ct-mgmt-card" style="display:none">
              <div class="ct-mgmt-title">📌 Maiores Credores</div>""")
# 15) janela de pagar: sem fornecedor cadastrado, o nome da conta aparece no lugar
troca("""  document.getElementById('mq-desc').innerHTML=`<strong>${l.fornecedor||'Sem fornecedor'}</strong><br>${l.historico||''}<br>""", """  const _nm=ctxEsc(String(l.historico||'').replace(/<[^>]*>/g,''));
  document.getElementById('mq-desc').innerHTML=`<strong>${ctxEsc(l.fornecedor||'')||_nm||'Conta sem nome'}</strong><br>${l.fornecedor?_nm:ctxEsc(l.plano||'')}<br>""")
open(sai, 'w', encoding='utf-8').write(s); print('encaixado:', len(s))
