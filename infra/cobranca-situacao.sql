-- ============================================================================
-- COBRANÇA — desde quando o contrato está bloqueado, e quem lê as tabelas
-- (já aplicado em 31/12/2026)
-- ============================================================================
-- 1. A cópia do IXC só guarda a situação de agora. A partir de 31/12/2026 cada mudança
--    de acesso ou de situação do contrato fica registrada, com a hora em que a cópia viu
--    (até 5 minutos depois). Quem usa: a aba Processos ("bloqueado desde").
create table if not exists public.contratos_situacao_hist (
  id bigint generated always as identity primary key,
  quando timestamptz not null default now(),
  ixc_contrato_id text not null,
  ixc_cliente_id text,
  acesso_de text,
  acesso_para text,
  contrato_de text,
  contrato_para text
);
create index if not exists contratos_situacao_hist_ctr on public.contratos_situacao_hist (ixc_contrato_id, quando desc);
comment on table public.contratos_situacao_hist is 'Mudanças de situação dos contratos do IXC, vistas pela cópia (a cada 5 minutos), desde 31/12/2026';

alter table public.contratos_situacao_hist enable row level security;
create policy situacao_hist_leitura on public.contratos_situacao_hist for select to authenticated using ((select public.cobranca_pode_ler()));
create policy situacao_hist_service on public.contratos_situacao_hist for all to service_role using (true) with check (true);
revoke all on table public.contratos_situacao_hist from anon, authenticated;
grant select on table public.contratos_situacao_hist to authenticated;
grant all on table public.contratos_situacao_hist to service_role;

create or replace function public.registrar_situacao_do_contrato()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  begin
    insert into public.contratos_situacao_hist (ixc_contrato_id, ixc_cliente_id, acesso_de, acesso_para, contrato_de, contrato_para)
    values (new.ixc_id, new.ixc_cliente_id, old.status_acesso, new.status_acesso, old.status_contrato, new.status_contrato);
  exception when others then
    raise warning 'contratos_situacao_hist: %', sqlerrm;   -- a cópia do IXC nunca para por causa disto
  end;
  return null;
end;
$$;
revoke all on function public.registrar_situacao_do_contrato() from public, anon, authenticated;

create trigger registrar_situacao after update on public.clientes_contratos
  for each row
  when (new.ixc_id is not null and (old.status_acesso is distinct from new.status_acesso or old.status_contrato is distinct from new.status_contrato))
  execute function public.registrar_situacao_do_contrato();

-- 2. Quem lê as tabelas da cobrança direto do navegador: só quem tem o módulo (a mesma
--    regra do servidor). Antes bastava atender no MoviTalk. O score (atend_cobranca_perfis)
--    continua aberto ao atendente: ele aparece no cadastro e no painel do cliente.
alter policy cob_config_leitura on public.atend_cobranca_config using ((select public.cobranca_pode_ler()));
alter policy cob_envios_leitura on public.atend_cobranca_envios using ((select public.cobranca_pode_ler()));
alter policy cob_optout_leitura on public.atend_cobranca_optout using ((select public.cobranca_pode_ler()));
alter policy cob_regua_leitura on public.atend_cobranca_regua using ((select public.cobranca_pode_ler()));
alter policy neg_leitura on public.atend_cobranca_negativacao using ((select public.cobranca_pode_ler()));

-- gravar, só o servidor
revoke insert, update, delete, truncate on public.atend_cobranca_config, public.atend_cobranca_envios, public.atend_cobranca_optout, public.atend_cobranca_regua, public.atend_cobranca_negativacao, public.atend_cobranca_perfis from anon, authenticated;

notify pgrst, 'reload schema';
