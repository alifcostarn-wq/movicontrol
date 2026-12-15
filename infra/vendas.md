# Pedidos online da MoviOn

Aplique uma vez, na ordem, vendas.sql, vendas-anexos.sql e vendas-integracao.sql em uma base nova. As três migrações já foram aplicadas no projeto MoviOne. A API usa as conexões do MoviTalk, sem chaves expostas no formulário. Para executar o teste local com Node 24, use `node --test infra/vendas.test.mjs`.

## Preparação

1. Em MoviOne → Clientes → Pedidos online → Configurar IXC, um administrador com atendimento habilitado escolhe a filial e o tipo de cliente de pessoa física. Os pares são lidos de até 80 cadastros recentes do IXC. Confirme a escolha com a equipe comercial. Inicie com o modo manual.
2. No domínio de produção, abra a ficha da conversa no MoviTalk e escolha Atendimento → Planos MoviOn → Enviar link de contratação. O endereço usa o domínio do atendimento. A prévia protegida da Vercel exige login e não deve ser enviada a clientes.
3. O convite dura sete dias e aceita um envio. O pedido inclui o plano, preço, promoções, dados, anexos opcionais, vencimento e preferência de instalação a partir do terceiro dia corrido. O cliente recebe confirmação de recebimento. A equipe ainda precisa confirmar cobertura e agenda.
4. Consulte a nota interna ou o último pedido no MoviTalk. No MoviOne, a fila permite abrir o pedido e baixar os anexos. O usuário precisa de acesso ao atendimento, à conversa e ao módulo Clientes.
5. Confira a ficha e envie ao IXC com um cadastro autorizado. Verifique o ID do IXC e o espelho no MoviOne. Só ative o envio automático se essa inclusão estiver correta. Desative-o no mesmo painel se precisar voltar ao modo manual. A mudança vale para novos pedidos.

## Tratamento de pendências

- CPF já cadastrado fica para revisão da titularidade. O sistema preserva o cadastro existente e não associa o WhatsApp automaticamente.
- Se houver recusa ou erro de consulta, verifique dados, permissões e requisitos da filial. O pedido fica salvo e pode ser reprocessado.
- Se a resposta da inclusão se perder, use Verificar no IXC. A consulta procura o CPF e a referência do pedido nas observações sem repetir o POST. Confira manualmente se o IXC não devolver a referência.
- Se o espelho falhar depois de a inclusão ser confirmada, a verificação tenta importar o cliente pelo ID. O sincronizador regular também continua ativo.
- Arquivos ficam restritos ao MoviOne e MoviTalk. A ficha do IXC recebe dados cadastrais e observações do pedido. A escolha de pagamento é uma preferência. Contratos, cobranças e ordens de serviço não são criados pelo formulário.
