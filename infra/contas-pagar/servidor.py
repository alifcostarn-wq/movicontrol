# Mudanças do servidor: a tela que decide sobre o a pagar passa a ser "pagar" (python3 -I servidor.py pasta-do-repositorio)
import sys
R = sys.argv[1].rstrip('/') + '/'
def troca(arq, pares):
    s = open(R + arq, encoding='utf-8').read()
    for a, b in pares:
        assert s.count(a) == 1, (arq, s.count(a), a[:90]); s = s.replace(a, b)
    open(R + arq, 'w', encoding='utf-8').write(s)
troca('api/ixc-sync.js', [("quem.modulos.includes('contas')) && !soVe(quem, 'contas')));", "quem.modulos.includes('pagar')) && !soVe(quem, 'pagar')));")])
troca('api/atendimento.js', [("export const TELAS_FINANCEIRAS = ['painel', 'diario', 'fluxo', 'contas', 'compras',", "export const TELAS_FINANCEIRAS = ['painel', 'diario', 'fluxo', 'pagar', 'contas', 'compras',")])
