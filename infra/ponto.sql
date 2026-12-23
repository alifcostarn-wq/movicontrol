-- Uma instalação MoviOne, uma base NexoPonto. A permissão abrange todas as empresas.
-- Preserva a ordem dos campos para os instantâneos de fechamento e desfazer lote.
create table public.ponto_base (
  id smallint primary key check (id = 1),
  versao bigint not null default 0 check (versao >= 0),
  dados text,
  alterado_em timestamptz,
  alterado_por uuid,
  constraint ponto_formato check (
    (versao = 0 and dados is null) or
    (versao > 0 and dados is not null and coalesce(
      jsonb_typeof(dados::jsonb -> 'companies') = 'array'
      and jsonb_array_length(dados::jsonb -> 'companies') > 0
      and dados::jsonb ->> 'version' = '1',false))
  )
);
alter table public.ponto_base enable row level security;
revoke all on public.ponto_base from public, anon, authenticated;
grant select, update (dados, versao) on public.ponto_base to authenticated;
insert into public.ponto_base(id) values (1);

create policy ponto_ler on public.ponto_base for select to authenticated
using ((select exists (
  select 1 from public.perfis p
  where p.id = (select auth.uid()) and
    (p.perfil = 'admin' or (p.perfil in ('operador','visualizador')
     and jsonb_typeof(p.modulos) = 'array' and p.modulos ? 'ponto'))
)));

create policy ponto_gravar on public.ponto_base for update to authenticated
using ((select exists (
  select 1 from public.perfis p
  where p.id = (select auth.uid()) and
    (p.perfil = 'admin' or (p.perfil = 'operador'
     and jsonb_typeof(p.modulos) = 'array' and p.modulos ? 'ponto'
     and not coalesce(p.modulos_ver ? 'ponto',false)))
)))
with check (id = 1 and dados is not null);

create function public.ponto_revisao() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  if new.versao is distinct from old.versao + 1 then
    raise exception 'Versão do ponto desatualizada';
  end if;
  new.alterado_em := now();
  new.alterado_por := auth.uid();
  return new;
end;
$$;
revoke all on function public.ponto_revisao() from public, anon, authenticated;
create trigger ponto_revisao before update on public.ponto_base
for each row execute function public.ponto_revisao();
