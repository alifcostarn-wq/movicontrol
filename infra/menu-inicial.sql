-- Menu inicial do MoviOne: movimento do MoviTalk nos últimos dias (12/2026).
--
-- Só contagens, no fuso de Fortaleza; nenhum dado de cliente. Quem chama é o
-- servidor (ação "resumo" de /api/atendimento): o navegador não tem acesso.
--   dias:             quantos clientes diferentes chamaram em cada dia
--   finalizados_hoje: conversas com a nota "Atendimento finalizado" de hoje.
--                     A coluna "resolvidos" não serve para isso: um aviso
--                     enviado também cria conversa já resolvida.
create or replace function public.atend_movimento_menu(p_dias integer default 14)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  with base as (
    select (now() at time zone 'America/Fortaleza')::date as hoje,
           greatest(1, least(coalesce(p_dias, 14), 31)) - 1 as volta
  ), chamou as (
    select (m.created_at at time zone 'America/Fortaleza')::date as dia,
           count(distinct m.conversa_id)::int as n
      from atend_mensagens m, base b
     where m.direcao = 'in'
       and m.created_at >= ((b.hoje - b.volta)::timestamp at time zone 'America/Fortaleza')
     group by 1
  )
  select jsonb_build_object(
    'dias', (select jsonb_agg(jsonb_build_object('d', g::date, 'n', coalesce(c.n, 0)) order by g)
               from base b
               cross join lateral generate_series(b.hoje - b.volta, b.hoje, interval '1 day') g
               left join chamou c on c.dia = g::date),
    'finalizados_hoje', (select count(distinct m.conversa_id)::int
               from atend_mensagens m, base b
              where m.direcao = 'sys' and m.origem = 'encerramento'
                and m.created_at >= (b.hoje::timestamp at time zone 'America/Fortaleza'))
  );
$$;

revoke all on function public.atend_movimento_menu(integer) from public, anon, authenticated;
grant execute on function public.atend_movimento_menu(integer) to service_role;
