-- ============================================================================
-- VELOCIDADE AO VIVO DO CLIENTE
-- ----------------------------------------------------------------------------
-- Quem mede é um programa pequeno (medidor/medidor.py) num servidor da empresa
-- com endereço fixo. Ele pergunta ao MikroTik, com um usuário que só lê, quanto
-- o cliente está usando, por até 5 minutos.
--
--   tela ── velocidade_pedir ──▶ banco ── aviso (Realtime) ──▶ medidor
--   medidor ── medidor_ciclo ──▶ banco (pega o pedido; devolve o fim)
--   medidor ── amostras no canal da leitura (Realtime) ──▶ tela
--
-- O medidor só faz conexões de saída e não conhece a chave de serviço: entra com
-- um token próprio, criado no servidor na instalação. Aqui fica só o resumo dele.
-- Do cliente, o medidor recebe apenas o login. As amostras não são guardadas: do
-- pedido ficam quem pediu, de qual login (o número do IXC), quando e por quanto
-- tempo.
-- ============================================================================

create table if not exists public.velocidade_medidor (
  id            smallint primary key default 1 check (id = 1),
  codigo_hash   text,                       -- código de instalação: uso único e com prazo
  codigo_ate    timestamptz,
  token_hash    text,                       -- resumo (sha256) do token do medidor
  topico        text,                       -- canal por onde o medidor é chamado
  mk_host       text,                       -- endereço sugerido na instalação
  mk_porta      integer not null default 8729,
  testar        boolean not null default false,
  instalado_em  timestamptz,
  visto_em      timestamptz,                -- último contato do medidor
  ip            text,
  versao        text,
  mk_situacao   text,                       -- ok, porta_fechada, sem_certificado, senha_recusada...
  mk_detalhe    text,
  mk_em         timestamptz,
  mk_nome       text,
  mk_versao     text
);
insert into public.velocidade_medidor (id) values (1) on conflict (id) do nothing;

create table if not exists public.velocidade_leituras (
  id            uuid primary key default gen_random_uuid(),
  canal         text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  login_ixc_id  text not null,
  pedido_por    uuid,
  pedido_em     timestamptz not null default now(),
  situacao      text not null default 'pedida' check (situacao in ('pedida', 'lendo', 'fim', 'erro')),
  motivo        text,
  lendo_em      timestamptz,
  fim_em        timestamptz,
  segundos      integer
);
create index if not exists velocidade_leituras_vivas on public.velocidade_leituras (pedido_em) where situacao in ('pedida', 'lendo');

-- ninguém lê nem grava direto: só pelas funções abaixo
alter table public.velocidade_medidor enable row level security;
alter table public.velocidade_leituras enable row level security;
revoke all on public.velocidade_medidor, public.velocidade_leituras from anon, authenticated;

-- Quem pode ver: o escritório (MoviOne), quem atende no MoviTalk, e o técnico só
-- do cliente de uma OS dele (de hoje, marcada para a frente ou dos últimos 3 dias).
create or replace function public.velocidade_pode(p_login text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
           select 1 from public.perfis p
           where p.id = (select auth.uid()) and p.perfil is distinct from 'tecnico'
             and (p.perfil in ('admin', 'operador', 'visualizador') or coalesce(p.atendimento, false)))
      or exists (
           select 1 from public.campo_os o
           join public.clientes_logins l on lower(l.login) = lower(o.login_cliente)
           where l.ixc_id = p_login and o.tecnico_id = public.frota_tecnico_id()
             and coalesce(o.status, '') <> 'cancelada'
             and o.data >= (now() at time zone 'America/Fortaleza')::date - 3);
$$;

-- o que ninguém atendeu ou passou da hora sai da fila
create or replace function public.velocidade_vencer()
returns void
language sql security definer set search_path = '' as $$
  update public.velocidade_leituras
     set situacao = case when situacao = 'pedida' then 'erro' else 'fim' end,
         motivo = case when situacao = 'pedida' then 'sem_resposta' else coalesce(motivo, 'tempo') end, fim_em = now()
   where (situacao = 'pedida' and pedido_em < now() - interval '40 seconds')
      or (situacao = 'lendo' and lendo_em < now() - interval '6 minutes');
$$;

-- A tela pede a leitura de um login (o número dele no IXC). Quem já está vendo o
-- mesmo cliente entra na mesma leitura; no máximo 4 clientes ao mesmo tempo.
create or replace function public.velocidade_pedir(p_login text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  m public.velocidade_medidor;
  s public.velocidade_leituras;
  v_plano integer;
begin
  if v_uid is null or not public.velocidade_pode(p_login) then
    return jsonb_build_object('ok', false, 'erro', 'sem_acesso');
  end if;
  select * into m from public.velocidade_medidor where id = 1;
  if m.token_hash is null then return jsonb_build_object('ok', false, 'erro', 'nao_instalado'); end if;
  if m.visto_em is null or m.visto_em < now() - interval '6 minutes' then
    return jsonb_build_object('ok', false, 'erro', 'medidor_desligado');
  end if;
  select l.velocidade_mbps into v_plano from public.clientes_logins l where l.ixc_id = p_login and coalesce(l.login, '') <> '';
  if not found then return jsonb_build_object('ok', false, 'erro', 'login'); end if;

  perform pg_advisory_xact_lock(hashtext('velocidade_pedir'));
  perform public.velocidade_vencer();
  select * into s from public.velocidade_leituras x
   where x.login_ixc_id = p_login and x.situacao in ('pedida', 'lendo') and x.pedido_em > now() - interval '4 minutes'
   order by x.pedido_em desc limit 1;
  if not found then
    if (select count(*) from public.velocidade_leituras x where x.situacao in ('pedida', 'lendo')) >= 4 then
      return jsonb_build_object('ok', false, 'erro', 'ocupado');
    end if;
    insert into public.velocidade_leituras (login_ixc_id, pedido_por) values (p_login, v_uid) returning * into s;
    perform realtime.send(jsonb_build_object('id', s.id), 'pedido', m.topico, false);
  end if;
  return jsonb_build_object('ok', true, 'id', s.id, 'canal', 'velocidade:' || s.canal, 'plano', v_plano, 'segundos', 300);
end;
$$;

-- Como está uma leitura (quando a amostra não chega, a tela pergunta o motivo) e
-- se o recurso está ligado, para a tela saber se mostra o botão.
create or replace function public.velocidade_situacao(p_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  m public.velocidade_medidor;
begin
  if (select auth.uid()) is null or not exists (select 1 from public.perfis p where p.id = (select auth.uid())) then
    return jsonb_build_object('ok', false, 'erro', 'sem_acesso');
  end if;
  select * into m from public.velocidade_medidor where id = 1;
  return jsonb_build_object('ok', true, 'instalado', m.token_hash is not null,
    'ligado', coalesce(m.visto_em > now() - interval '6 minutes', false), 'mikrotik', m.mk_situacao,
    'leitura', (select jsonb_build_object('situacao', x.situacao, 'motivo', x.motivo) from public.velocidade_leituras x
                 where x.id = p_id and public.velocidade_pode(x.login_ixc_id)));
end;
$$;

-- ---------- o lado do medidor (entra sem login de pessoa, com o token dele) ----------
create or replace function public.velocidade_ip()
returns text
language sql stable set search_path = '' as $$
  select left(coalesce(nullif(h ->> 'cf-connecting-ip', ''), nullif(btrim(split_part(h ->> 'x-forwarded-for', ',', 1)), '')), 45)
  from (select nullif(current_setting('request.headers', true), '')::jsonb as h) x;
$$;

-- Troca o código de instalação (uso único, com prazo) pelo cadastro do token. O
-- token nasce no servidor; aqui chega só o resumo dele.
create or replace function public.medidor_parear(p_codigo text, p_token_hash text, p_versao text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.velocidade_medidor;
begin
  select * into m from public.velocidade_medidor where id = 1 for update;
  if m.codigo_hash is null or m.codigo_ate is null or m.codigo_ate < now() or coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$'
     or m.codigo_hash <> encode(sha256(convert_to(upper(regexp_replace(coalesce(p_codigo, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex') then
    return jsonb_build_object('ok', false, 'erro', 'codigo');
  end if;
  update public.velocidade_medidor
     set token_hash = p_token_hash, codigo_hash = null, codigo_ate = null, topico = 'medidor:' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
         instalado_em = now(), visto_em = now(), ip = public.velocidade_ip(), versao = left(p_versao, 20),
         mk_situacao = null, mk_detalhe = null, mk_em = null, mk_nome = null, mk_versao = null, testar = false
   where id = 1 returning * into m;
  return jsonb_build_object('ok', true, 'topico', m.topico, 'mk_host', m.mk_host, 'mk_porta', m.mk_porta, 'ip', m.ip);
end;
$$;

-- O contato do medidor: diz como está, entrega o fim das leituras e leva os
-- pedidos novos (de cada um, só o login, o canal e o tempo).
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
         mk_em = case when p ? 'mk' then now() else mk_em end
   where id = 1;

  if jsonb_typeof(p -> 'fins') = 'array' then
    update public.velocidade_leituras x
       set situacao = case when f.erro then 'erro' else 'fim' end, motivo = left(f.motivo, 40), segundos = f.segundos, fim_em = now()
      from (select (e ->> 'id')::uuid as id, coalesce((e ->> 'erro')::boolean, false) as erro, e ->> 'motivo' as motivo, (e ->> 'segundos')::integer as segundos
              from jsonb_array_elements(p -> 'fins') e) f
     where x.id = f.id and x.situacao in ('pedida', 'lendo');
  end if;
  perform public.velocidade_vencer();

  with pega as (
    update public.velocidade_leituras set situacao = 'lendo', lendo_em = now()
     where situacao = 'pedida' and pedido_em > now() - interval '40 seconds'
    returning id, canal, login_ixc_id)
  select jsonb_agg(jsonb_build_object('id', g.id, 'canal', 'velocidade:' || g.canal, 'login', l.login, 'segundos', 300)) into v_pedidos
    from pega g join public.clientes_logins l on l.ixc_id = g.login_ixc_id;
  return jsonb_build_object('ok', true, 'pedidos', coalesce(v_pedidos, '[]'::jsonb), 'testar', m.testar);
end;
$$;

-- quem chama o quê
revoke all on function public.velocidade_pode(text), public.velocidade_vencer(), public.velocidade_pedir(text), public.velocidade_situacao(uuid),
  public.velocidade_ip(), public.medidor_parear(text, text, text), public.medidor_ciclo(text, jsonb) from public, anon, authenticated;
grant execute on function public.velocidade_pedir(text), public.velocidade_situacao(uuid) to authenticated;
grant execute on function public.medidor_parear(text, text, text), public.medidor_ciclo(text, jsonb) to anon;
