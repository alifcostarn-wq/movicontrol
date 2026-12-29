-- ============================================================================
-- MIKROTIK: a base do monitoramento (29/12/2026)
-- ----------------------------------------------------------------------------
-- Continua o infra/velocidade.sql e o infra/velocidade-v2.sql. Só acrescenta:
-- nada é apagado.
--
--   * O vigia do medidor (versão 4) olha o MikroTik a cada minuto e manda:
--     - avisos (mikrotik_eventos): link caiu, voltou ou oscilou; queda geral
--       de clientes e a volta deles; MikroTik sem resposta, de volta ou
--       reiniciado; internet (o ping pelo MikroTik) sem resposta e a volta;
--     - a cada 5 minutos, uma amostra (mikrotik_amostras): clientes ligados,
--       CPU, memória livre, temperatura, ping e o tráfego médio de cada link.
--   * Ping e traceroute pedidos pela tela, feitos pelo próprio MikroTik: até um
--     IP, um nome ou o IP que um cliente tem agora (pelo login PPPoE). O resumo
--     fica em velocidade_leituras.resultado.
--
-- Quem vê e pede: o administrador ou quem tem "Roteadores" liberado em
-- Usuários (velocidade_gestor). As amostras crescem uma linha a cada 5 minutos
-- (cerca de 290 por dia).
-- ============================================================================

-- ---------- parte 1: tabelas, colunas e os conferidores de valor ----------
alter table public.velocidade_leituras add column if not exists alvo text;
alter table public.velocidade_leituras add column if not exists resultado jsonb;

create table if not exists public.mikrotik_amostras (
  id            bigint generated always as identity primary key,
  em            timestamptz not null default now(),
  clientes      integer,
  cpu           smallint,
  memoria_livre bigint,
  temperatura   numeric(5, 1),
  ping_ms       numeric(8, 1),
  ping_perda    smallint,                  -- % dos pings sem resposta nos 5 minutos
  links         jsonb not null default '{}'::jsonb   -- {"ether1": [entrando_bps, saindo_bps, ligado 1/0], ...}
);
create index if not exists mikrotik_amostras_em on public.mikrotik_amostras (em desc);

create table if not exists public.mikrotik_eventos (
  id            bigint generated always as identity primary key,
  em            timestamptz not null default now(),   -- quando o medidor viu
  tipo          text not null,
  alvo          text not null default '',             -- o link, ou o endereço do ping
  detalhe       jsonb not null default '{}'::jsonb,
  recebido_em   timestamptz not null default now()
);
create index if not exists mikrotik_eventos_em on public.mikrotik_eventos (em desc);

alter table public.mikrotik_amostras enable row level security;
alter table public.mikrotik_eventos enable row level security;

-- O que chega do medidor nunca derruba o contato dele: valor estranho vira nulo
-- e data fora do lugar vira "agora".
create or replace function public.mikrotik_num(p text, p_min numeric, p_max numeric)
returns numeric
language sql immutable set search_path = '' as $$
  select case when p ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' then least(greatest(p::numeric, p_min), p_max) end;
$$;

create or replace function public.mikrotik_quando(p text)
returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if coalesce(p, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$' then
    return now();
  end if;
  return least(greatest(p::timestamptz, now() - interval '3 days'), now());
exception when others then
  return now();
end;
$$;

-- ---------- parte 2: o contato do medidor ----------
-- Como antes, mais: o resultado dos testes de rede, os avisos e as amostras do
-- vigia, e o alvo dos pedidos de ping e traceroute.
create or replace function public.medidor_ciclo(p_token text, p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.velocidade_medidor;
  v_pedidos jsonb;
begin
  select * into m from public.velocidade_medidor
   where id = 1 and token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if not found then return jsonb_build_object('ok', false, 'erro', 'token'); end if;

  update public.velocidade_medidor
     set visto_em = now(), ip = coalesce(public.velocidade_ip(), ip), versao = coalesce(left(p ->> 'versao', 20), versao), testar = false,
         mk_situacao = coalesce(left(p -> 'mk' ->> 'situacao', 40), mk_situacao),
         mk_detalhe = case when p ? 'mk' then left(p -> 'mk' ->> 'detalhe', 200) else mk_detalhe end,
         mk_nome = coalesce(left(p -> 'mk' ->> 'nome', 60), mk_nome), mk_versao = coalesce(left(p -> 'mk' ->> 'versao', 40), mk_versao),
         mk_host = coalesce(left(p -> 'mk' ->> 'host', 80), mk_host),
         mk_info = case when jsonb_typeof(p -> 'mk' -> 'info') = 'object' and length((p -> 'mk' -> 'info')::text) < 2000
                        then (p -> 'mk' -> 'info') || jsonb_build_object('em', now()) else mk_info end,
         mk_em = case when p ? 'mk' then now() else mk_em end
   where id = 1;

  if jsonb_typeof(p -> 'fins') = 'array' then
    update public.velocidade_leituras x
       set situacao = case when f.erro then 'erro' else 'fim' end, motivo = left(f.motivo, 40), segundos = f.segundos, fim_em = now(),
           resultado = case when jsonb_typeof(f.resultado) = 'object' and length(f.resultado::text) < 8000 then f.resultado else x.resultado end
      from (select (e ->> 'id')::uuid as id, coalesce((e ->> 'erro')::boolean, false) as erro, e ->> 'motivo' as motivo,
                   (e ->> 'segundos')::integer as segundos, e -> 'resultado' as resultado
              from jsonb_array_elements(p -> 'fins') e) f
     where x.id = f.id and x.situacao in ('pedida', 'lendo');
  end if;
  perform public.velocidade_vencer();

  -- o vigia: avisos e amostras (o que vier estranho fica de fora, sem derrubar o contato)
  begin
    if jsonb_typeof(p -> 'eventos') = 'array' then
      insert into public.mikrotik_eventos (em, tipo, alvo, detalhe)
      select public.mikrotik_quando(q.e ->> 'em'), q.e ->> 'tipo', left(coalesce(q.e ->> 'alvo', ''), 80),
             case when jsonb_typeof(q.e -> 'detalhe') = 'object' and length((q.e -> 'detalhe')::text) < 2000 then q.e -> 'detalhe' else '{}'::jsonb end
        from (select e from jsonb_array_elements(p -> 'eventos') e limit 200) q
       where jsonb_typeof(q.e) = 'object' and coalesce(q.e ->> 'tipo', '') ~ '^[a-z_]{3,40}$';
    end if;
    if jsonb_typeof(p -> 'amostras') = 'array' then
      insert into public.mikrotik_amostras (em, clientes, cpu, memoria_livre, temperatura, ping_ms, ping_perda, links)
      select public.mikrotik_quando(q.a ->> 'em'),
             public.mikrotik_num(q.a ->> 'clientes', 0, 1000000)::integer,
             public.mikrotik_num(q.a ->> 'cpu', 0, 100)::smallint,
             public.mikrotik_num(q.a ->> 'memoria_livre', 0, 1e15)::bigint,
             public.mikrotik_num(q.a ->> 'temperatura', -100, 300)::numeric(5, 1),
             public.mikrotik_num(q.a ->> 'ping_ms', 0, 1000000)::numeric(8, 1),
             public.mikrotik_num(q.a ->> 'ping_perda', 0, 100)::smallint,
             case when jsonb_typeof(q.a -> 'links') = 'object' and length((q.a -> 'links')::text) < 8000 then q.a -> 'links' else '{}'::jsonb end
        from (select a from jsonb_array_elements(p -> 'amostras') a limit 100) q
       where jsonb_typeof(q.a) = 'object';
    end if;
  exception when others then
    raise warning 'medidor_ciclo: avisos e amostras ignorados (%)', sqlerrm;
  end;

  -- pedido de velocidade sem login que se ache: encerra já, com o motivo
  update public.velocidade_leituras x set situacao = 'erro', motivo = 'login', fim_em = now()
   where x.situacao = 'pedida' and x.tipo = 'velocidade' and coalesce(x.usuario, '') = ''
     and not exists (select 1 from public.clientes_logins l where l.ixc_id = x.login_ixc_id and coalesce(l.login, '') <> '');

  with pega as (
    update public.velocidade_leituras set situacao = 'lendo', lendo_em = now()
     where situacao = 'pedida' and pedido_em > now() - interval '40 seconds'
    returning id, canal, login_ixc_id, tipo, usuario, alvo)
  select jsonb_agg(jsonb_build_object('id', g.id, 'canal', 'velocidade:' || g.canal, 'tipo', g.tipo, 'segundos', 300, 'alvo', g.alvo,
           'login', case when g.tipo = 'velocidade' then coalesce(nullif(g.usuario, ''),
                      (select l.login from public.clientes_logins l where l.ixc_id = g.login_ixc_id and coalesce(l.login, '') <> '' limit 1))
                         when g.tipo in ('ping', 'traceroute') then nullif(g.usuario, '') end))
    into v_pedidos
    from pega g;
  return jsonb_build_object('ok', true, 'pedidos', coalesce(v_pedidos, '[]'::jsonb), 'testar', m.testar);
end;
$$;

-- ---------- parte 3: o que a tela pede e vê ----------
-- Ping ou traceroute feito pelo MikroTik: até um IP ou nome (p_alvo) ou até o IP
-- que um cliente tem agora (p_login, o login PPPoE). Conta no limite de 4
-- leituras ao mesmo tempo.
create or replace function public.mikrotik_teste(p_tipo text, p_alvo text default null, p_login text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_alvo text := nullif(btrim(coalesce(p_alvo, '')), '');
  v_login text := nullif(btrim(coalesce(p_login, '')), '');
  m public.velocidade_medidor;
  s public.velocidade_leituras;
begin
  if not public.velocidade_gestor() then return jsonb_build_object('ok', false, 'erro', 'sem_acesso'); end if;
  if coalesce(p_tipo, '') not in ('ping', 'traceroute') then return jsonb_build_object('ok', false, 'erro', 'tipo'); end if;
  if (v_alvo is null) = (v_login is null)
     or (v_alvo is not null and v_alvo !~ '^[A-Za-z0-9][A-Za-z0-9.:-]{0,79}$') then
    return jsonb_build_object('ok', false, 'erro', 'alvo');
  end if;
  if v_login is not null and (length(v_login) > 64 or v_login ~ '[[:cntrl:]]') then
    return jsonb_build_object('ok', false, 'erro', 'login');
  end if;
  select * into m from public.velocidade_medidor where id = 1;
  if m.token_hash is null then return jsonb_build_object('ok', false, 'erro', 'nao_instalado'); end if;
  if m.visto_em is null or m.visto_em < now() - interval '6 minutes' then
    return jsonb_build_object('ok', false, 'erro', 'medidor_desligado');
  end if;
  if coalesce(substring(m.versao from '^[0-9]+'), '0')::integer < 4 then     -- o medidor antigo não sabe fazer
    return jsonb_build_object('ok', false, 'erro', 'medidor_antigo');
  end if;
  perform pg_advisory_xact_lock(hashtext('velocidade_pedir'));
  perform public.velocidade_vencer();
  if (select count(*) from public.velocidade_leituras x where x.situacao in ('pedida', 'lendo')) >= 4 then
    return jsonb_build_object('ok', false, 'erro', 'ocupado');
  end if;
  insert into public.velocidade_leituras (login_ixc_id, pedido_por, tipo, usuario, alvo)
  values ('', v_uid, p_tipo, v_login, v_alvo) returning * into s;
  perform realtime.send(jsonb_build_object('id', s.id), 'pedido', m.topico, false);
  return jsonb_build_object('ok', true, 'id', s.id, 'canal', 'velocidade:' || s.canal);
end;
$$;

-- O painel do MikroTik: as amostras e os avisos das últimas horas (até 3 dias)
-- e os últimos testes de rede.
create or replace function public.mikrotik_painel(p_horas integer default 24)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_desde timestamptz := now() - make_interval(hours => least(greatest(coalesce(p_horas, 24), 1), 72));
begin
  if not public.velocidade_gestor() then return jsonb_build_object('ok', false, 'erro', 'sem_acesso'); end if;
  return jsonb_build_object('ok', true, 'agora', now(), 'desde', v_desde,
    'amostras', coalesce((select jsonb_agg(jsonb_build_object('em', a.em, 'clientes', a.clientes, 'cpu', a.cpu,
                  'memoria_livre', a.memoria_livre, 'temperatura', a.temperatura, 'ping_ms', a.ping_ms,
                  'ping_perda', a.ping_perda, 'links', a.links) order by a.em)
                  from (select * from public.mikrotik_amostras where em >= v_desde order by em desc limit 900) a), '[]'::jsonb),
    'eventos', coalesce((select jsonb_agg(jsonb_build_object('em', e.em, 'tipo', e.tipo, 'alvo', e.alvo, 'detalhe', e.detalhe) order by e.em desc)
                  from (select * from public.mikrotik_eventos where em >= v_desde order by em desc limit 500) e), '[]'::jsonb),
    'testes', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'tipo', x.tipo, 'alvo', x.alvo, 'login', x.usuario,
                  'situacao', x.situacao, 'motivo', x.motivo, 'resultado', x.resultado, 'pedido_em', x.pedido_em) order by x.pedido_em desc)
                  from (select * from public.velocidade_leituras where tipo in ('ping', 'traceroute') and pedido_em >= v_desde
                         order by pedido_em desc limit 50) x), '[]'::jsonb));
end;
$$;

-- Como está uma leitura: agora também o resultado de um ping ou traceroute.
create or replace function public.velocidade_situacao(p_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  m public.velocidade_medidor;
  v jsonb;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.perfis p where p.id = (select auth.uid())) then
    return jsonb_build_object('ok', false, 'erro', 'sem_acesso');
  end if;
  select * into m from public.velocidade_medidor where id = 1;
  v := jsonb_build_object('ok', true, 'instalado', m.token_hash is not null,
    'ligado', coalesce(m.visto_em > now() - interval '6 minutes', false), 'mikrotik', m.mk_situacao,
    'leitura', (select jsonb_build_object('situacao', x.situacao, 'motivo', x.motivo, 'segundos', x.segundos)
                       || case when x.tipo in ('ping', 'traceroute')
                               then jsonb_build_object('tipo', x.tipo, 'alvo', x.alvo, 'resultado', x.resultado) else '{}'::jsonb end
                  from public.velocidade_leituras x
                 where x.id = p_id and (public.velocidade_gestor() or (x.tipo not in ('ping', 'traceroute') and public.velocidade_pode(x.login_ixc_id)))));
  if public.velocidade_gestor() then
    v := v || jsonb_build_object('gestor', true,
      'admin', exists (select 1 from public.perfis p where p.id = (select auth.uid()) and p.perfil = 'admin'),
      'medidor', jsonb_build_object('instalado_em', m.instalado_em, 'visto_em', m.visto_em, 'versao', m.versao, 'ip', m.ip,
                   'testar', m.testar, 'codigo_ate', case when m.codigo_hash is not null and m.codigo_ate > now() then m.codigo_ate end),
      'mk', jsonb_build_object('host', m.mk_host, 'situacao', m.mk_situacao, 'detalhe', m.mk_detalhe, 'em', m.mk_em,
                   'nome', m.mk_nome, 'versao', m.mk_versao, 'info', m.mk_info),
      'agora', now());
  end if;
  return v;
end;
$$;

-- ---------- parte 4: quem chama o quê ----------
revoke all on public.mikrotik_amostras, public.mikrotik_eventos from anon, authenticated;
revoke all on function public.mikrotik_num(text, numeric, numeric), public.mikrotik_quando(text),
  public.mikrotik_teste(text, text, text), public.mikrotik_painel(integer) from public, anon, authenticated;
grant execute on function public.mikrotik_teste(text, text, text), public.mikrotik_painel(integer) to authenticated;
