-- Análise do Contas a Receber (30/12/2026): o que as abas Projeção e Indicadores (e as seguintes)
-- leem além de ixc_receber_ler. Só aditivo; rodar em migrações pequenas.

-- Etapa 1 (migração movione_receber_analise_1): o grupo de cada cliente na Cobrança inteligente,
-- para a previsão de entradas. A tabela atend_cobranca_perfis só é lida pelo MoviTalk; aqui vale a
-- mesma regra de quem pode ver o Contas a Receber.
create or replace function public.ixc_receber_perfis()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.ixc_receber_pode_ler() then raise exception 'Seu usuário não pode ver o Contas a Receber' using errcode = '42501'; end if;
  return jsonb_build_object(
    'em', (select max(p.atualizado_em) from atend_cobranca_perfis p),
    -- cliente do IXC → [faixa (1 paga em dia … 4 risco alto), chance (%) de passar de 3, 7 e 15 dias, atraso típico]
    'perfis', coalesce((select jsonb_object_agg(p.ixc_id, jsonb_build_array(p.faixa, p.chance_3, p.chance_7, p.chance_15, p.atraso_tipico))
                          from atend_cobranca_perfis p where p.faixa between 1 and 4), '{}'::jsonb));
end $$;
revoke all on function public.ixc_receber_perfis() from public, anon;
grant execute on function public.ixc_receber_perfis() to authenticated, service_role;

-- Etapa 2 (migração movione_receber_analise_2, 30/12/2026): ixc_receber_ler passou a mandar a forma de
-- pagamento de cada recebimento (tipo_recebimento: P Pix, B boleto, D dinheiro, CD cartão) e, em cada
-- título, se a baixa foi à mão (M) ou pelo retorno do banco (R). A função continua em infra/ixc-receber.sql
-- (parte 3); a migração foi só o "create or replace" dela, sem mudar quem pode chamar.

-- Etapa 4 (migração movione_receber_analise_3, 31/12/2026): os relatórios salvos de cada pessoa ("Meus relatórios")
-- e as checagens que a leitura de sempre (ixc_receber_ler) não traz. Só aditivo.

-- "Meus relatórios": cada pessoa vê e muda só os seus. Guarda o modelo, o período, os filtros, as colunas, a busca
-- e a ordem (config), nunca dado de cliente.
create table if not exists public.receber_relatorios (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null default auth.uid(),
  nome text not null,
  config jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now(),
  constraint receber_relatorios_nome_ck check (char_length(btrim(nome)) between 1 and 50),
  constraint receber_relatorios_config_ck check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 4000)
);
create unique index if not exists receber_relatorios_nome_uq on public.receber_relatorios (usuario_id, lower(btrim(nome)));
alter table public.receber_relatorios enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'receber_relatorios' and policyname = 'receber_relatorios_meus') then
    create policy receber_relatorios_meus on public.receber_relatorios for all to authenticated
      using (usuario_id = (select auth.uid()))
      with check (usuario_id = (select auth.uid()) and (select public.ixc_receber_pode_ler()));
  end if;
end $$;
comment on table public.receber_relatorios is 'Relatórios salvos do Contas a Receber ("Meus relatórios"): cada pessoa vê só os seus.';

/* Checagens do Contas a Receber, só leitura:
   sem_baixa  título que o IXC marca como recebido sem nenhum recebimento no espelho, com baixa desde o início dele:
              [título, cliente, vencimento, valor (centavos), baixado em, renegociado, contrato]
   estornos   recebimento desfeito no IXC (b: o espelho marca removido) e título que o IXC marca como estornado
              (t: vale a última mudança no IXC), dos últimos 13 meses:
              [b|t, título, cliente, dia do recebimento, quando, valor (centavos), banco do MoviOne (ou −conta do IXC), situação do título]
   diario     as linhas do IXC no Livro Diário (recebimento e tarifa) por dia e banco, dos últimos 400 dias:
              [dia, banco, nome do banco, linhas, conciliadas, recebido (centavos), tarifa (centavos)] */
create or replace function public.ixc_receber_checagens()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_desde date; v_diario date;
begin
  if not public.ixc_receber_pode_ler() then raise exception 'Seu usuário não pode ver o Contas a Receber' using errcode = '42501'; end if;
  select coalesce(c.receber_desde, date '2026-01-01') into v_desde from ixc_sync_config c where c.id = 1;
  v_diario := public.ixc_receber_inicio();
  return jsonb_build_object('hoje', v_hoje, 'desde', v_desde, 'diario_desde', v_diario,
    'sem_baixa', coalesce((select jsonb_agg(jsonb_build_array(t.id, nm.nome, t.vencimento, round(t.valor * 100)::bigint, coalesce(t.baixado_em, t.pago_em), t.renegociado, t.ixc_contrato_id)
                             order by coalesce(t.baixado_em, t.pago_em) desc nulls last, t.id)
        from ixc_areceber t
        left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = t.ixc_cliente_id order by z.id limit 1) nm on true
       where not t.removido and t.status = 'R' and coalesce(t.baixado_em, t.pago_em, t.vencimento) >= v_desde
         and not exists (select 1 from ixc_areceber_baixas b where b.titulo_id = t.id and not b.removido and b.valor <> 0)), '[]'::jsonb),
    'estornos', coalesce((select jsonb_agg(x.l order by x.quando desc) from (
        select jsonb_build_array('b', b.titulo_id, nm.nome, b.dia, (b.mudou_em at time zone 'America/Fortaleza')::date, round(b.valor * 100)::bigint,
                                 coalesce(k.banco_id, -b.banco_ixc, 0), t.status) as l, (b.mudou_em at time zone 'America/Fortaleza') as quando
          from ixc_areceber_baixas b
          left join ixc_areceber t on t.id = b.titulo_id
          left join ixc_receber_bancos k on k.ixc_contas_id = b.banco_ixc
          left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = t.ixc_cliente_id order by z.id limit 1) nm on true
         where b.removido and b.valor <> 0 and b.mudou_em >= now() - interval '13 months'
        union all
        select jsonb_build_array('t', t.id, nm.nome, coalesce(t.baixado_em, t.pago_em), t.mudou_no_ixc::date, round(t.valor * 100)::bigint, 0, t.status), t.mudou_no_ixc
          from ixc_areceber t
          left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = t.ixc_cliente_id order by z.id limit 1) nm on true
         where t.estornado and not t.removido and t.mudou_no_ixc >= (now() at time zone 'America/Fortaleza') - interval '13 months') x), '[]'::jsonb),
    'diario', coalesce((select jsonb_agg(jsonb_build_array(z.dia, z.banco, z.nome, z.n, z.conc, z.rec, z.tar) order by z.dia desc, z.banco) from (
        select coalesce(l.data_efetivacao, l.data) as dia, l.conta_id as banco, max(bc.nome) as nome, count(*) as n, count(*) filter (where l.conciliado) as conc,
               round(sum(case when l.origem_chave like 'r|%' then coalesce(l.recebido, 0) else 0 end) * 100)::bigint as rec,
               round(sum(case when l.origem_chave like 't|%' then coalesce(l.pago, 0) else 0 end) * 100)::bigint as tar
          from lancamentos l left join bancos bc on bc.id = l.conta_id
         where l.origem = 'ixc' and not coalesce(l.deletado, false) and (l.origem_chave like 'r|%' or l.origem_chave like 't|%')
           and coalesce(l.data_efetivacao, l.data) >= v_hoje - 400
         group by 1, 2) z), '[]'::jsonb));
end $$;

-- Etapa 4, acesso (migração movione_receber_analise_3_acesso, separada para a parte aditiva passar sozinha):
-- só quem entra no sistema chama as checagens (a função também confere o perfil por dentro).
revoke all on function public.ixc_receber_checagens() from public, anon;
grant execute on function public.ixc_receber_checagens() to authenticated, service_role;
