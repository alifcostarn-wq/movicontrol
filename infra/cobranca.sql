-- Cobrança (30/12/2026): texto da etapa para quem já está bloqueado.
-- As regras de quem recebe ficam em api/_cobranca.js; as tabelas atend_cobranca_*
-- já existiam. Só aditivo.
alter table public.atend_cobranca_regua add column if not exists tpl_bloqueado text;
comment on column public.atend_cobranca_regua.tpl_bloqueado is 'Texto da etapa para quem já está com a internet bloqueada (opcional). Sem ele, uma etapa que fala em bloqueio não é enviada a quem já está bloqueado.';

-- A base da tela de Cobrança sai do espelho do IXC (ixc_areceber), e não de uma
-- leitura de 24 meses do IXC pelo navegador a cada abertura. Só códigos, datas e
-- valores: nome e telefone a página já tem no cadastro.
create or replace function public.cobranca_pode_ler()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p.perfil = 'admin' or (p.perfil in ('operador', 'visualizador')
      and (p.modulos is null or jsonb_typeof(p.modulos) <> 'array' or p.modulos ? 'cobranca'))
    from perfis p where p.id = auth.uid()), false)
$$;
revoke all on function public.cobranca_pode_ler() from public, anon;
grant execute on function public.cobranca_pode_ler() to authenticated, service_role;

-- titulos: [id, cliente, contrato, vencimento, pago em, valor, em aberto, recebido, situação]
-- (valores em centavos; A aberto, P em parte, R recebido). Pagos: 13 meses.
create or replace function public.cobranca_base()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_desde date := (date_trunc('month', now() at time zone 'America/Fortaleza') - interval '12 months')::date;
begin
  if not public.cobranca_pode_ler() then raise exception 'Seu usuário não pode ver a Cobrança' using errcode = '42501'; end if;
  return jsonb_build_object(
    'lido_em', (select receber_em from ixc_sync_config where id = 1), 'desde', v_desde,
    'titulos', coalesce((select jsonb_agg(jsonb_build_array(t.id, t.ixc_cliente_id, t.ixc_contrato_id, t.vencimento, t.pago_em, round(t.valor * 100)::bigint,
        round(t.aberto * 100)::bigint, round(coalesce(b.v, t.recebido) * 100)::bigint, t.status) order by t.vencimento, t.id)
      from ixc_areceber t
      left join (select titulo_id, sum(valor) v from ixc_areceber_baixas where not removido group by 1) b on b.titulo_id = t.id
      where not t.removido and t.vencimento is not null and (t.status in ('A', 'P') or (t.status = 'R' and t.vencimento >= v_desde))), '[]'::jsonb));
end $$;
revoke all on function public.cobranca_base() from public, anon;
grant execute on function public.cobranca_base() to authenticated, service_role;
