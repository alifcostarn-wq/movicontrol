-- COMODATO DO MOVIONE → IXC (30/12/2026)
-- O que o técnico lança na OS (material e aparelho) vai para o comodato do contrato no IXC.
--
-- Como o IXC guarda (lido em 30/12, documentação em wikiapiprovedor.ixcsoft.com.br):
--   * cliente_contrato_comodato: a aba "Comodato" do contrato. Filtra e ordena por "movimento_produtos.*".
--   * su_oss_mov_comodato_wiz: a mesma coisa vista pela OS (id_oss_chamado). Só leitura.
--   * su_oss_mov_comodato_wiz_novo: INCLUI o comodato na OS. Não é lista: qualquer chamada tenta incluir.
--   * empréstimo = tipo S, situação E (emprestado) ou D (devolvido, com id_devolucao);
--     devolução = tipo E, situação B (baixa).
--   * a equipe sempre usou: preço de cadastro do produto (preco_base), unidade do produto, almoxarifado 1,
--     filial 1, classificação tributária 1, estoque S, fator 1. O IXC aceita saldo negativo.
--   * produto de tipo P (ONU e outros) leva o patrimônio; os de tipo O e C, não.
--   * de julho a dezembro de 2026 só houve devoluções: nenhum empréstimo foi lançado.

-- ---------- parte 1: saber o que já existe lá ----------
-- ixc_mov_id: o lançamento do IXC (movimento_produtos) que representa este comodato ou este material.
-- Quem tem o número nunca é enviado de novo.
alter table public.campo_comodato add column if not exists ixc_mov_id text;
alter table public.campo_os_pecas add column if not exists ixc_mov_id text;
create unique index if not exists campo_comodato_ixc_mov_uq on public.campo_comodato (ixc_mov_id) where ixc_mov_id is not null;
comment on column public.campo_comodato.ixc_mov_id is 'Lançamento do comodato no IXC (movimento_produtos.id). Preenchido = já está no IXC, não enviar.';
comment on column public.campo_os_pecas.ixc_mov_id is 'Lançamento deste material no comodato do IXC (movimento_produtos.id). Preenchido = já está no IXC, não enviar.';

-- os comodatos que vieram do IXC na carga de 09/12 já estão lá
update public.campo_comodato m set ixc_mov_id = x.id_movimento
  from public.ixc_patrimonio_comodato x
 where x.patrimonio_id = m.ixc_patrimonio_id and x.status = 'ok' and x.id_movimento is not null and m.ixc_mov_id is null;

-- o roteador mais emprestado pela equipe ficou fora da carga porque o saldo dele no IXC era negativo
insert into public.campo_estoque (nome, sku, ixc_produto_id, categoria, unidade, qtd_atual, qtd_minima, valor_unitario, escopo, ativo, serializado)
select 'ROTEADOR GREATEK GWR-1200AC', 'IXC-184', '184', 'Roteador', 'unid.', 0, 0, 0, 'cliente', true, false
 where not exists (select 1 from public.campo_estoque where sku = 'IXC-184');

-- ---------- parte 2: chave de liga/desliga ----------
-- 'desligado' (nada anda), 'teste' (só a OS de comodato_ixc_teste) e 'ativo'. Envio: api/_ixc_comodato.js
alter table public.ixc_sync_config add column if not exists comodato_ixc text not null default 'desligado';
alter table public.ixc_sync_config add column if not exists comodato_ixc_teste bigint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ixc_sync_config_comodato_ixc_check') then
    alter table public.ixc_sync_config add constraint ixc_sync_config_comodato_ixc_check check (comodato_ixc in ('desligado', 'teste', 'ativo'));
  end if;
end $$;
create index if not exists ixc_acoes_comodato_id on public.ixc_acoes ((resposta->>'id')) where acao = 'comodato' and status = 'feita';

-- ---------- parte 3: ações da fila ----------
alter table public.ixc_acoes
  drop constraint ixc_acoes_acao_check,
  add constraint ixc_acoes_acao_check check (acao = any (array['abrir', 'encaminhar', 'agendar', 'reagendamento', 'assumir', 'executar', 'fechar', 'localizacao', 'fibra_vinculo', 'comodato', 'comodato_devolver', 'comodato_apagar']::text[]));
