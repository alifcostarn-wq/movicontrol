-- ============================================================================
-- COBRANÇA — toda a dívida vencida, por situação do cliente e idade
-- (já aplicado em 31/12/2026)
-- ----------------------------------------------------------------------------
-- cobranca_base só traz 24 meses (é o que o score usa). Aqui entra tudo o que está em
-- aberto na cópia do IXC, separado: cliente ativo, negativado, ex-cliente e quem não tem
-- contrato na cópia. Só totais: nenhum nome. Quem usa: o Painel da Cobrança
-- (api/atendimento.js, ação cobranca.carteira).
-- ============================================================================
create or replace function public.cobranca_carteira()
returns jsonb
language sql stable
set search_path to 'public'
as $$
  with h as (select (now() at time zone 'America/Fortaleza')::date as d),
  s as (
    select ixc_cliente_id as cli, bool_or(status_contrato = 'A') as ativo, bool_or(status_contrato = 'N') as negativado
      from public.clientes_contratos group by 1
  ), t as (
    select a.id, a.ixc_cliente_id as cli, a.aberto,
           case when s.cli is null then 'sem_contrato' when s.ativo then 'ativo' when s.negativado then 'negativado' else 'ex_cliente' end as grupo,
           -- 1: até 15 dias · 2: 16 a 30 · 3: 31 a 60 · 4: 61 a 90 · 5: 91 dias a 1 ano · 6: 1 a 5 anos · 7: mais de 5 anos
           case when a.vencimento < (h.d - interval '5 years')::date then 7 when h.d - a.vencimento <= 15 then 1 when h.d - a.vencimento <= 30 then 2
                when h.d - a.vencimento <= 60 then 3 when h.d - a.vencimento <= 90 then 4 when h.d - a.vencimento <= 365 then 5 else 6 end as faixa,
           -- recebeu alguma mensagem depois de vencer (o lembrete de antes não é cobrança)
           exists (select 1 from public.atend_cobranca_envios e where e.fatura_id = a.id::text and e.status = 'enviado'
                    and (e.enviado_em at time zone 'America/Fortaleza')::date > a.vencimento) as cobrada
      from public.ixc_areceber a cross join h left join s on s.cli = a.ixc_cliente_id
     where not a.removido and a.status in ('A', 'P') and a.aberto > 0 and a.vencimento < h.d
  )
  select jsonb_build_object(
    'lido_em', (select receber_em from public.ixc_sync_config where id = 1),
    'grupos', coalesce((select jsonb_object_agg(g.grupo, to_jsonb(g) - 'grupo') from (
      select grupo, count(*) as faturas, count(distinct cli) as clientes, sum(aberto) as valor,
             count(*) filter (where cobrada) as cobradas, coalesce(sum(aberto) filter (where cobrada), 0) as valor_cobrado
        from t group by grupo) g), '{}'::jsonb),
    'faixas', coalesce((select jsonb_agg(to_jsonb(f) order by f.grupo, f.faixa) from (
      select grupo, faixa, count(*) as faturas, sum(aberto) as valor from t group by 1, 2) f), '[]'::jsonb));
$$;
revoke all on function public.cobranca_carteira() from public, anon, authenticated;
grant execute on function public.cobranca_carteira() to service_role;
notify pgrst, 'reload schema';
