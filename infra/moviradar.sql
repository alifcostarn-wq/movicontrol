-- Apenas o backend do MoviRadar acessa a coleta. Nenhuma credencial no repositório.
-- O cron do Supabase entrega um bilhete de uso único à função da Vercel.
create schema moviradar;
revoke all on schema moviradar from public, anon, authenticated;
grant usage on schema moviradar to service_role;

create table moviradar.estado (
    singleton boolean primary key default true check(singleton),
    revisao bigint not null default 0,
    dados jsonb not null default '{}'::jsonb,
    atualizado timestamptz,
    reserva uuid,
    expira timestamptz
);
insert into moviradar.estado(singleton) values (true);
create table moviradar.dias (
    dia date primary key,
    medicoes jsonb not null
);
create table moviradar.chamadas (
    bilhete uuid primary key default gen_random_uuid(),
    criado timestamptz not null default now()
);
alter table moviradar.estado enable row level security;
alter table moviradar.dias enable row level security;
alter table moviradar.chamadas enable row level security;
revoke all on all tables in schema moviradar from public,anon,authenticated;
grant select,update on moviradar.estado to service_role;
grant select,insert,update,delete on moviradar.dias to service_role;
grant select,delete on moviradar.chamadas to service_role;

create function public.moviradar_ler() returns jsonb
language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object('estado',dados,'coletando',coalesce(expira>now(),false),'revisao',revisao)
 from moviradar.estado where singleton
$$;

create function public.moviradar_reservar(p_bilhete uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  registro moviradar.estado;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  amostras jsonb;
begin
  delete from moviradar.chamadas where bilhete=p_bilhete and criado > now() - interval '3 minutes';
  if not found then return null; end if;
  update moviradar.estado set reserva=gen_random_uuid(), expira=now()+interval '3 minutes'
   where singleton and (expira is null or expira<now()) returning * into registro;
  if not found then return jsonb_build_object('ocupado',true); end if;
  select coalesce(jsonb_object_agg(dia::text,medicoes),'{}'::jsonb) into amostras
    from moviradar.dias where dia in (
      select hoje - 7*s - n from generate_series(0,4) s cross join generate_series(0,2) n
    );
  return jsonb_build_object('reserva',registro.reserva,'estado',registro.dados,'dias',amostras,'hoje',hoje);
end $$;

create function public.moviradar_gravar(p_reserva uuid, p_estado jsonb, p_dias jsonb) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if jsonb_typeof(p_estado) is distinct from 'object' or jsonb_typeof(p_dias) is distinct from 'object' then
    raise exception 'Formato de ciclo inválido';
  end if;
  update moviradar.estado set dados=p_estado, revisao=revisao+1, atualizado=now(), reserva=null, expira=null
   where singleton and reserva=p_reserva and expira>now();
  if not found then return false; end if;
  insert into moviradar.dias(dia,medicoes)
    select key::date,value from jsonb_each(p_dias) where key::date between hoje-3 and hoje
    on conflict (dia) do update set medicoes=excluded.medicoes;
  delete from moviradar.dias where dia<hoje-89;
  return true;
end $$;

revoke execute on function public.moviradar_ler(),public.moviradar_reservar(uuid),public.moviradar_gravar(uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.moviradar_ler(),public.moviradar_reservar(uuid),public.moviradar_gravar(uuid,jsonb,jsonb) to service_role;

create function moviradar.solicitar() returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  v_bilhete uuid;
  v_id bigint;
begin
  delete from moviradar.chamadas where criado<now()-interval '3 minutes';
  if exists(select from moviradar.estado where expira>now()) or exists(select from moviradar.chamadas) then return null; end if;
  insert into moviradar.chamadas default values returning bilhete into v_bilhete;
  select net.http_post(
    url:='https://movicontrol.vercel.app/api/moviradar',
    body:='{}'::jsonb,
    headers:=jsonb_build_object('Content-Type','application/json','X-MoviRadar-Coleta',v_bilhete::text),
    timeout_milliseconds:=125000
  ) into v_id;
  return v_id;
end $$;
revoke execute on function moviradar.solicitar() from public,anon,authenticated,service_role;
-- O agendamento é feito após a publicação e a validação do primeiro ciclo.
