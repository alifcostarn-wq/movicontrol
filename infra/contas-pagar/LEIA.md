# Contas a Pagar em módulo próprio (guardado, ainda NÃO ligado)

Esta pasta não vai para o site (`.vercelignore`). Nada aqui muda o MoviOne até ser aplicado.

- `contas-pagar-dados.js`: as regras e os números, sem tela.
- `contas-pagar.js` e `contas-pagar.css`: a tela (Dashboard, Lançamentos, Agendamentos, KPIs, BI, Relatórios e Auditoria).
- `encaixar.py`: encaixa o módulo no `index.html` e deixa a tela antiga só com o Contas a Receber.
- `banco.sql`: campos novos em `lancamentos` e a permissão da tela "pagar".
- `servidor.py`: a mesma permissão em `api/ixc-sync.js` e `api/atendimento.js`.

## Para publicar (só com o ok do Alif)

1. Aplicar `banco.sql` como migração, antes de tudo.
2. `python3 -I infra/contas-pagar/encaixar.py index.html index.html`
3. Mover os três arquivos `contas-pagar*` para a raiz.
4. `python3 -I infra/contas-pagar/servidor.py .`
5. Apagar esta pasta no mesmo commit, publicar e conferir no ar.

Cada troca confere o texto antes: se o `index.html` mudou, o comando para sem gravar nada.

## Etapa seguinte

Centros de custo (bairros, projetos do MoviFiber e OS) com dados reais e rateio.
