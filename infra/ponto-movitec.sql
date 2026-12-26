-- Ponto do técnico pelo moviTec: selfie e localização obrigatórias, integrado ao NexoPonto.
-- Aplicado no Supabase (projeto MoviOne) em 23/12/2026 em 6 migrações pequenas:
--   movione_ponto_movitec_1_tabela, _2_acesso, _3_selfies, _4_bater, _5_consultas (aditivas)
--   e _6_restrito (tira o acesso de quem não está logado, como no resto do NexoPonto).
-- Pode ser rodado de novo sem estragar nada (create or replace / if not exists).
-- Se rodar de novo, rode também o bloco [6] de infra/ponto-integracao.sql em seguida: é ele que faz
-- ponto_movitec_batidas, ponto_movitec_detalhes e a policy das selfies respeitarem o acesso por empresa.
--
-- Como funciona
-- - ponto_batidas: uma linha por batida. RLS ligado e sem policy: ninguém lê nem grava
--   direto pela API. A batida gravada não muda (sem update/delete); ajuste, abono e banco
--   de horas são feitos no NexoPonto.
-- - O técnico bate pelo moviTec: a selfie sobe para o bucket privado "ponto-selfies"
--   (<tecnico_id>/<aaaa>/<mm>/<id>.jpg, só na pasta dele) e depois chama ponto_bater.
--   Sem selfie no bucket ou sem localização, a batida é recusada.
-- - Com internet, a hora é a do servidor (clock_timestamp() menos o tempo entre o toque e a
--   chegada, no máximo 2 min). Sem internet, a batida fica no celular e sobe depois: a hora
--   é a do celular corrigida pela diferença do relógio dele e a batida fica marcada offline.
-- - O escritório (admin, ou operador/visualizador com o módulo "ponto") consulta pelo
--   NexoPonto: ponto_movitec_batidas (período) e ponto_movitec_detalhes (com a selfie).

-- ===================== 01-tabela =====================
-- Batidas de ponto feitas no moviTec, com selfie e localização obrigatórias.
-- Só inserção: o técnico grava pela função ponto_bater e ninguém altera nem
-- apaga pela API (RLS ligada e nenhuma política). A batida original fica
-- intacta; o tratamento (ajuste, abono) é feito no NexoPonto, que guarda os
-- originais à parte.
create table if not exists public.ponto_batidas (
  id uuid primary key,
  tecnico_id bigint not null references public.campo_tecnicos(id),
  user_id uuid not null,
  em timestamptz not null,
  hora_origem text not null check (hora_origem in ('servidor', 'aparelho')),
  em_aparelho timestamptz,
  relogio_dif_s integer,
  offline boolean not null default false,
  recebido_em timestamptz not null default now(),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  precisao integer not null check (precisao between 0 and 100000),
  gps_em timestamptz,
  selfie text not null unique check (selfie ~ '^[0-9]+/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}[.]jpg$'),
  aparelho text check (char_length(aparelho) <= 300),
  constraint ponto_batidas_local_valido check (not (lat = 0 and lng = 0))
);
create index if not exists ponto_batidas_tecnico_em on public.ponto_batidas (tecnico_id, em desc);
create index if not exists ponto_batidas_em on public.ponto_batidas (em);
alter table public.ponto_batidas enable row level security;
comment on table public.ponto_batidas is
  'Ponto do moviTec: hora do servidor (ou do aparelho, se feita sem internet), localização e selfie. Só inserção, pela função ponto_bater.';
comment on column public.ponto_batidas.hora_origem is
  'servidor: hora oficial do servidor. aparelho: batida feita sem internet, com a hora do celular corrigida pela diferença do relógio medida no envio.';
comment on column public.ponto_batidas.relogio_dif_s is
  'Diferença do relógio do celular no envio, em segundos (positivo = celular adiantado).';

-- ===================== 02-acesso =====================
-- Quem é o técnico desta sessão e quem pode ver ou tratar o ponto no NexoPonto.
-- As regras de acesso são as mesmas da tabela ponto_base (módulo "ponto").
create or replace function public.ponto_tecnico_id()
returns bigint language sql stable security definer set search_path = '' as $$
  select t.id from public.campo_tecnicos t
  where t.user_id = (select auth.uid()) and coalesce(t.status, 'ativo') <> 'inativo'
  order by t.id limit 1;
$$;

create or replace function public.ponto_permitido(p_acao text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_acao in ('ver', 'editar') and exists (
    select 1 from public.perfis p
    where p.id = (select auth.uid()) and (
      p.perfil = 'admin' or (
        jsonb_typeof(p.modulos) = 'array' and p.modulos ? 'ponto' and (
          (p_acao = 'ver' and p.perfil in ('operador', 'visualizador'))
          or (p_acao = 'editar' and p.perfil = 'operador' and not coalesce(p.modulos_ver ? 'ponto', false))
        )
      )
    )
  );
$$;

grant execute on function public.ponto_tecnico_id() to authenticated;
grant execute on function public.ponto_permitido(text) to authenticated;

-- ===================== 03-selfies =====================
-- Selfies do ponto: pasta privada, só JPG de até 1 MB.
-- O técnico envia só para a pasta dele (<id do técnico>/<ano>/<mês>/<id da batida>.jpg)
-- e ninguém substitui nem apaga pela API. Quem vê: o próprio técnico (as dele) e
-- quem tem o NexoPonto liberado.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ponto-selfies', 'ponto-selfies', false, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and policyname = 'ponto_selfie_enviar') then
    create policy ponto_selfie_enviar on storage.objects for insert to authenticated
      with check (
        bucket_id = 'ponto-selfies'
        and name ~ '^[0-9]+/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}[.]jpg$'
        and split_part(name, '/', 1) = (select public.ponto_tecnico_id())::text
      );
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and policyname = 'ponto_selfie_ver') then
    create policy ponto_selfie_ver on storage.objects for select to authenticated
      using (
        bucket_id = 'ponto-selfies'
        and (
          (select public.ponto_permitido('ver'))
          or split_part(name, '/', 1) = (select public.ponto_tecnico_id())::text
        )
      );
  end if;
end $$;

-- ===================== 04-bater =====================
-- Bater o ponto pelo moviTec. A selfie já precisa estar na pasta privada e a
-- localização é obrigatória: sem as duas, a batida não entra.
-- Hora oficial:
--   com internet: a do servidor, menos o tempo (até 2 min) entre o toque em
--   "Registrar ponto" e a chegada (subir a selfie com sinal fraco demora);
--   sem internet: a do celular no momento da batida, corrigida pela diferença
--   do relógio do celular medida na hora do envio. Fica marcada "offline".
-- Repetir o envio da mesma batida (a resposta se perdeu) devolve a que já foi gravada.
create or replace function public.ponto_bater(
  p_id uuid,
  p_lat double precision,
  p_lng double precision,
  p_precisao numeric,
  p_selfie text,
  p_gps_em timestamptz default null,
  p_decorrido_ms bigint default null,
  p_em_aparelho timestamptz default null,
  p_agora_aparelho timestamptz default null,
  p_offline boolean default false,
  p_aparelho text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tec bigint := public.ponto_tecnico_id();
  v_agora timestamptz := clock_timestamp();
  v_em timestamptz;
  v_origem text;
  v_dif integer;
  v_dia date;
  v_b public.ponto_batidas%rowtype;
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec podem bater o ponto.' using errcode = '42501';
  end if;
  if p_id is null then
    raise exception 'Identificador da batida ausente.' using errcode = '22023';
  end if;

  select * into v_b from public.ponto_batidas b where b.id = p_id;
  if found then
    if v_b.tecnico_id = v_tec then
      return jsonb_build_object('id', v_b.id, 'em', v_b.em,
        'data', to_char(v_b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
        'hora', to_char(v_b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
        'hora_origem', v_b.hora_origem, 'offline', v_b.offline, 'repetido', true);
    end if;
    raise exception 'Este identificador já foi usado em outra batida.' using errcode = '23505';
  end if;

  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180
     or (p_lat = 0 and p_lng = 0) or p_precisao is null or p_precisao < 0 or p_precisao > 100000 then
    raise exception 'A localização é obrigatória para bater o ponto.' using errcode = '23514';
  end if;

  if p_selfie is null or p_selfie !~ ('^' || v_tec::text || '/[0-9]{4}/[0-9]{2}/' || p_id::text || '[.]jpg$') then
    raise exception 'A selfie é obrigatória para bater o ponto.' using errcode = '23514';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'ponto-selfies' and o.name = p_selfie) then
    raise exception 'A selfie não chegou ao servidor. Tente de novo.' using errcode = '23503';
  end if;

  if p_agora_aparelho is not null then
    v_dif := greatest(least(round(extract(epoch from (p_agora_aparelho - v_agora))), 2000000000), -2000000000)::integer;
  end if;

  if not coalesce(p_offline, false) and p_decorrido_ms is not null and p_decorrido_ms >= 0 then
    v_em := v_agora - make_interval(secs => least(p_decorrido_ms, 120000) / 1000.0);
    v_origem := 'servidor';
  else
    if p_em_aparelho is null then
      raise exception 'Hora da batida ausente.' using errcode = '22023';
    end if;
    v_origem := 'aparelho';
    v_em := p_em_aparelho - coalesce(p_agora_aparelho - v_agora, interval '0');
    if v_em > v_agora then
      v_em := v_agora;
    end if;
    if v_em < v_agora - interval '7 days' then
      raise exception 'Batida guardada no aparelho há mais de 7 dias. Fale com o escritório.' using errcode = '22008';
    end if;
  end if;

  if exists (select 1 from public.ponto_batidas b where b.tecnico_id = v_tec
             and b.em > v_em - interval '1 minute' and b.em < v_em + interval '1 minute') then
    raise exception 'Você já bateu o ponto há menos de 1 minuto.' using errcode = '23505';
  end if;

  v_dia := (v_em at time zone 'America/Fortaleza')::date;
  if (select count(*) from public.ponto_batidas b where b.tecnico_id = v_tec
      and b.em >= (v_dia::timestamp at time zone 'America/Fortaleza')
      and b.em < ((v_dia + 1)::timestamp at time zone 'America/Fortaleza')) >= 8 then
    raise exception 'Limite de 8 batidas no dia. Fale com o escritório para ajustar o ponto de hoje.' using errcode = '54000';
  end if;

  begin
    insert into public.ponto_batidas (id, tecnico_id, user_id, em, hora_origem, em_aparelho, relogio_dif_s, offline,
      lat, lng, precisao, gps_em, selfie, aparelho)
    values (p_id, v_tec, (select auth.uid()), v_em, v_origem, p_em_aparelho, v_dif, coalesce(p_offline, false),
      p_lat, p_lng, round(p_precisao)::integer, p_gps_em, p_selfie, left(p_aparelho, 300));
  exception when unique_violation then
    select * into v_b from public.ponto_batidas b where b.id = p_id and b.tecnico_id = v_tec;
    if not found then
      raise exception 'Este identificador já foi usado em outra batida.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', v_b.id, 'em', v_b.em,
      'data', to_char(v_b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
      'hora', to_char(v_b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
      'hora_origem', v_b.hora_origem, 'offline', v_b.offline, 'repetido', true);
  end;

  return jsonb_build_object('id', p_id, 'em', v_em,
    'data', to_char(v_em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
    'hora', to_char(v_em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
    'hora_origem', v_origem, 'offline', coalesce(p_offline, false), 'repetido', false);
end;
$$;

grant execute on function public.ponto_bater(uuid, double precision, double precision, numeric, text, timestamptz,
  bigint, timestamptz, timestamptz, boolean, text) to authenticated;

-- ===================== 05-consultas =====================
-- Consultas do ponto do moviTec.
-- ponto_minhas_batidas: o técnico vê as próprias batidas (até 62 dias).
-- ponto_movitec_batidas: o NexoPonto busca as batidas de um período (até 124 dias)
--   e a lista de técnicos. As batidas entram no ponto sozinhas (ponto-integracao.sql [8]).
-- ponto_movitec_detalhes: selfie e local de até 60 batidas, para quem vê o ponto.
create or replace function public.ponto_minhas_batidas(p_dias integer default 7)
returns table (id uuid, em timestamptz, data text, hora text, offline boolean, hora_origem text,
               lat double precision, lng double precision, precisao integer, recebido_em timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tec bigint := public.ponto_tecnico_id();
  v_desde date := (now() at time zone 'America/Fortaleza')::date - least(greatest(coalesce(p_dias, 7), 0), 62);
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec têm ponto por aqui.' using errcode = '42501';
  end if;
  return query
  select b.id, b.em,
    to_char(b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
    to_char(b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
    b.offline, b.hora_origem, b.lat, b.lng, b.precisao, b.recebido_em
  from public.ponto_batidas b
  where b.tecnico_id = v_tec and b.em >= (v_desde::timestamp at time zone 'America/Fortaleza')
  order by b.em desc
  limit 500;
end;
$$;

create or replace function public.ponto_movitec_batidas(p_de date, p_ate date)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  if p_de is null or p_ate is null or p_de > p_ate or p_ate - p_de > 124 then
    raise exception 'Escolha um período de até 4 meses.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'agora', now(),
    'batidas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'tecnico_id', b.tecnico_id,
        'data', to_char(b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
        'hora', to_char(b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
        'em', b.em, 'lat', b.lat, 'lng', b.lng, 'precisao', b.precisao,
        'offline', b.offline, 'hora_origem', b.hora_origem, 'relogio_dif_s', b.relogio_dif_s
      ) order by b.em)
      from public.ponto_batidas b
      where b.em >= (p_de::timestamp at time zone 'America/Fortaleza')
        and b.em < ((p_ate + 1)::timestamp at time zone 'America/Fortaleza')
    ), '[]'::jsonb),
    'tecnicos', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'nome', t.nome,
        'ativo', coalesce(t.status, 'ativo') <> 'inativo') order by t.nome)
      from public.campo_tecnicos t
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.ponto_movitec_detalhes(p_ids uuid[])
returns table (id uuid, tecnico_id bigint, tecnico_nome text, em timestamptz, data text, hora text,
               lat double precision, lng double precision, precisao integer, gps_em timestamptz,
               offline boolean, hora_origem text, em_aparelho timestamptz, relogio_dif_s integer,
               recebido_em timestamptz, selfie text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) > 60 then
    raise exception 'Peça até 60 batidas por vez.' using errcode = '22023';
  end if;
  return query
  select b.id, b.tecnico_id, t.nome::text, b.em,
    to_char(b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
    to_char(b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'),
    b.lat, b.lng, b.precisao, b.gps_em, b.offline, b.hora_origem, b.em_aparelho, b.relogio_dif_s,
    b.recebido_em, b.selfie
  from public.ponto_batidas b
  join public.campo_tecnicos t on t.id = b.tecnico_id
  where b.id = any(p_ids)
  order by b.em;
end;
$$;

grant execute on function public.ponto_minhas_batidas(integer) to authenticated;
grant execute on function public.ponto_movitec_batidas(date, date) to authenticated;
grant execute on function public.ponto_movitec_detalhes(uuid[]) to authenticated;

-- ===================== 06-restrito =====================
-- Como o resto do NexoPonto: só quem está logado chama as funções do ponto, e a tabela
-- não é acessível pela API (as funções gravam e leem com as próprias regras).
revoke all on public.ponto_batidas from public, anon, authenticated;
revoke all on function public.ponto_tecnico_id() from public, anon;
revoke all on function public.ponto_permitido(text) from public, anon;
revoke all on function public.ponto_bater(uuid, double precision, double precision, numeric, text, timestamptz, bigint, timestamptz, timestamptz, boolean, text) from public, anon;
revoke all on function public.ponto_minhas_batidas(integer) from public, anon;
revoke all on function public.ponto_movitec_batidas(date, date) from public, anon;
revoke all on function public.ponto_movitec_detalhes(uuid[]) from public, anon;
grant execute on function public.ponto_tecnico_id() to authenticated;
grant execute on function public.ponto_permitido(text) to authenticated;
grant execute on function public.ponto_bater(uuid, double precision, double precision, numeric, text, timestamptz, bigint, timestamptz, timestamptz, boolean, text) to authenticated;
grant execute on function public.ponto_minhas_batidas(integer) to authenticated;
grant execute on function public.ponto_movitec_batidas(date, date) to authenticated;
grant execute on function public.ponto_movitec_detalhes(uuid[]) to authenticated;
