-- Veículos: baixa das previsões de manutenção (realizada ou dispensada).
-- Complementa infra/frota.sql e infra/frota-detalhes.sql. Só acrescenta colunas; é reaplicável.
begin;

alter table public.frota_lancamentos
  -- a manutenção nova diz qual previsão ela realizou (uma previsão só pode ser realizada uma vez)
  add column if not exists atende_previsao_id uuid references public.frota_lancamentos(id) on delete set null,
  -- previsão que não será feita: sai da agenda sem precisar de um serviço novo
  add column if not exists previsao_dispensada_em timestamptz,
  add column if not exists previsao_dispensada_motivo varchar(500);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frota_baixa_previsao'
                 and conrelid = 'public.frota_lancamentos'::regclass) then
    alter table public.frota_lancamentos add constraint frota_baixa_previsao check (
      (atende_previsao_id is null or (tipo = 'manutencao' and atende_previsao_id <> id))
      and (previsao_dispensada_em is null or tipo = 'manutencao')
      and (previsao_dispensada_motivo is null or previsao_dispensada_em is not null)
    );
  end if;
end;
$$;

create unique index if not exists frota_lancamentos_atende_previsao_uidx
  on public.frota_lancamentos (atende_previsao_id) where atende_previsao_id is not null;

-- A previsão realizada tem de ser uma manutenção prevista do mesmo veículo.
create or replace function public.frota_conferir_previsao()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.atende_previsao_id is not null and not exists (
    select 1 from public.frota_lancamentos p
    where p.id = new.atende_previsao_id and p.veiculo_id = new.veiculo_id and p.tipo = 'manutencao'
      and (p.proxima_data is not null or p.proximo_km is not null)
  ) then
    raise exception 'A previsão realizada precisa ser uma manutenção prevista do mesmo veículo.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists frota_conferir_previsao on public.frota_lancamentos;
create trigger frota_conferir_previsao
  before insert or update of atende_previsao_id, veiculo_id on public.frota_lancamentos
  for each row execute function public.frota_conferir_previsao();

revoke all on function public.frota_conferir_previsao() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
