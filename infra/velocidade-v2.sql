-- ============================================================================
-- VELOCIDADE AO VIVO, parte 2 (29/12/2026): a tela MikroTik do MoviOne
-- ----------------------------------------------------------------------------
-- Continua o infra/velocidade.sql. Só acrescenta: nada é apagado.
--
--   * como o MikroTik está (nome, versão, carga, memória, temperatura e quantos
--     clientes estão ligados), que o medidor conta a cada 5 minutos;
--   * "Testar agora" pela tela;
--   * o código de instalação do medidor gerado pelo próprio MoviOne;
--   * a lista dos clientes ligados agora, lida no MikroTik na hora e mandada
--     direto para a tela que pediu (não é guardada);
--   * a velocidade ao vivo pedida pelo login PPPoE (da lista), além do número
--     do login no IXC (o Diagnóstico do cliente).
--
-- Quem usa a tela MikroTik: o administrador ou quem tem "Roteadores" liberado
-- em Usuários (a mesma chave da tela Roteadores). O código de instalação, só o
-- administrador.
-- ============================================================================

-- ---------- parte 1: colunas e quem cuida da rede ----------
alter table public.velocidade_medidor add column if not exists mk_info jsonb;
alter table public.velocidade_leituras add column if not exists tipo text not null default 'velocidade';
alter table public.velocidade_leituras add column if not exists usuario text;

create or replace function public.velocidade_gestor()
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.perfis p
                  where p.id = (select auth.uid()) and p.perfil is distinct from 'tecnico'
                    and (p.perfil = 'admin' or coalesce(p.roteadores, false)));
$$;

-- ---------- parte 2: o contato do medidor ----------
-- Agora guarda também como o MikroTik está (info) e o endereço que o medidor usa,
-- e entrega o tipo do pedido (velocidade ou a lista dos clientes) com o login.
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
       set situacao = case when f.erro then 'erro' else 'fim' end, motivo = left(f.motivo, 40), segundos = f.segundos, fim_em = now()
      from (select (e ->> 'id')::uuid as id, coalesce((e ->> 'erro')::boolean, false) as erro, e ->> 'motivo' as motivo, (e ->> 'segundos')::integer as segundos
              from jsonb_array_elements(p -> 'fins') e) f
     where x.id = f.id and x.situacao in ('pedida', 'lendo');
  end if;
  perform public.velocidade_vencer();

  -- pedido de velocidade sem login que se ache: encerra já, com o motivo
  update public.velocidade_leituras x set situacao = 'erro', motivo = 'login', fim_em = now()
   where x.situacao = 'pedida' and x.tipo = 'velocidade' and coalesce(x.usuario, '') = ''
     and not exists (select 1 from public.clientes_logins l where l.ixc_id = x.login_ixc_id and coalesce(l.login, '') <> '');

  with pega as (
    update public.velocidade_leituras set situacao = 'lendo', lendo_em = now()
     where situacao = 'pedida' and pedido_em > now() - interval '40 seconds'
    returning id, canal, login_ixc_id, tipo, usuario)
  select jsonb_agg(jsonb_build_object('id', g.id, 'canal', 'velocidade:' || g.canal, 'tipo', g.tipo, 'segundos', 300,
           'login', case when g.tipo = 'velocidade' then coalesce(nullif(g.usuario, ''),
                      (select l.login from public.clientes_logins l where l.ixc_id = g.login_ixc_id and coalesce(l.login, '') <> '' limit 1)) end))
    into v_pedidos
    from pega g;
  return jsonb_build_object('ok', true, 'pedidos', coalesce(v_pedidos, '[]'::jsonb), 'testar', m.testar);
end;
$$;

-- ---------- parte 3: o que a tela vê ----------
-- Para todos (como antes): se o recurso está ligado e como está uma leitura.
-- Para quem cuida da rede: também o medidor e o MikroTik por inteiro.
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
                  from public.velocidade_leituras x
                 where x.id = p_id and (public.velocidade_gestor() or public.velocidade_pode(x.login_ixc_id))));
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

-- ---------- parte 4: pedidos da tela MikroTik ----------
-- "Testar agora": o medidor acorda na hora e testa o MikroTik de novo.
create or replace function public.medidor_testar()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.velocidade_medidor;
begin
  if not public.velocidade_gestor() then return jsonb_build_object('ok', false, 'erro', 'sem_acesso'); end if;
  update public.velocidade_medidor set testar = true where id = 1 and token_hash is not null returning * into m;
  if not found then return jsonb_build_object('ok', false, 'erro', 'nao_instalado'); end if;
  perform realtime.send(jsonb_build_object('testar', true), 'pedido', m.topico, false);
  return jsonb_build_object('ok', true, 'ligado', coalesce(m.visto_em > now() - interval '6 minutes', false), 'antes', m.mk_em);
end;
$$;

-- O código de instalação: uso único, vale 1 dia. Aqui fica só o resumo dele.
-- Gerar um novo não desliga o medidor que já está instalado: só a instalação
-- nova, quando usar o código, toma o lugar dele.
create or replace function public.medidor_codigo(p_mk_host text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_codigo text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));
  v_host text := nullif(btrim(coalesce(p_mk_host, '')), '');
begin
  if not exists (select 1 from public.perfis p where p.id = (select auth.uid()) and p.perfil = 'admin') then
    return jsonb_build_object('ok', false, 'erro', 'sem_acesso');
  end if;
  if v_host is not null and v_host !~ '^[A-Za-z0-9.-]{4,80}$' then
    return jsonb_build_object('ok', false, 'erro', 'endereco');
  end if;
  update public.velocidade_medidor
     set codigo_hash = encode(sha256(convert_to(replace(v_codigo, '-', ''), 'UTF8')), 'hex'),
         codigo_ate = now() + interval '1 day', mk_host = coalesce(v_host, mk_host)
   where id = 1;
  return jsonb_build_object('ok', true, 'codigo', v_codigo, 'ate', now() + interval '1 day',
    'comando', 'curl -fsSL https://movicontrol.vercel.app/medidor/instalar.sh | bash -s -- ' || v_codigo);
end;
$$;

-- A lista dos clientes ligados agora. Quem já está esperando a mesma lista
-- entra nela; conta junto no limite de 4 leituras ao mesmo tempo.
create or replace function public.velocidade_clientes()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  m public.velocidade_medidor;
  s public.velocidade_leituras;
begin
  if not public.velocidade_gestor() then return jsonb_build_object('ok', false, 'erro', 'sem_acesso'); end if;
  select * into m from public.velocidade_medidor where id = 1;
  if m.token_hash is null then return jsonb_build_object('ok', false, 'erro', 'nao_instalado'); end if;
  if m.visto_em is null or m.visto_em < now() - interval '6 minutes' then
    return jsonb_build_object('ok', false, 'erro', 'medidor_desligado');
  end if;
  perform pg_advisory_xact_lock(hashtext('velocidade_pedir'));
  perform public.velocidade_vencer();
  select * into s from public.velocidade_leituras x
   where x.tipo = 'clientes' and x.situacao in ('pedida', 'lendo') and x.pedido_em > now() - interval '30 seconds'
   order by x.pedido_em desc limit 1;
  if not found then
    if (select count(*) from public.velocidade_leituras x where x.situacao in ('pedida', 'lendo')) >= 4 then
      return jsonb_build_object('ok', false, 'erro', 'ocupado');
    end if;
    insert into public.velocidade_leituras (login_ixc_id, pedido_por, tipo) values ('', v_uid, 'clientes') returning * into s;
    perform realtime.send(jsonb_build_object('id', s.id), 'pedido', m.topico, false);
  end if;
  return jsonb_build_object('ok', true, 'id', s.id, 'canal', 'velocidade:' || s.canal);
end;
$$;

-- A velocidade ao vivo pelo login PPPoE (o da lista, que pode nem estar no IXC,
-- como um login de teste). Se o login é de um cliente do IXC, divide a leitura
-- com quem já está vendo esse cliente pelo Diagnóstico.
create or replace function public.velocidade_pedir_usuario(p_usuario text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_usuario text := btrim(coalesce(p_usuario, ''));
  m public.velocidade_medidor;
  s public.velocidade_leituras;
  v_ixc text;
  v_plano integer;
begin
  if not public.velocidade_gestor() then return jsonb_build_object('ok', false, 'erro', 'sem_acesso'); end if;
  if v_usuario = '' or length(v_usuario) > 64 or v_usuario ~ '[[:cntrl:]]' then
    return jsonb_build_object('ok', false, 'erro', 'login');
  end if;
  select * into m from public.velocidade_medidor where id = 1;
  if m.token_hash is null then return jsonb_build_object('ok', false, 'erro', 'nao_instalado'); end if;
  if m.visto_em is null or m.visto_em < now() - interval '6 minutes' then
    return jsonb_build_object('ok', false, 'erro', 'medidor_desligado');
  end if;
  select l.ixc_id, l.velocidade_mbps into v_ixc, v_plano from public.clientes_logins l
   where lower(l.login) = lower(v_usuario) order by l.ativo desc nulls last limit 1;

  perform pg_advisory_xact_lock(hashtext('velocidade_pedir'));
  perform public.velocidade_vencer();
  select * into s from public.velocidade_leituras x
   where x.tipo = 'velocidade' and x.situacao in ('pedida', 'lendo') and x.pedido_em > now() - interval '4 minutes'
     and (lower(coalesce(x.usuario, '')) = lower(v_usuario) or (v_ixc is not null and x.login_ixc_id = v_ixc))
   order by x.pedido_em desc limit 1;
  if not found then
    if (select count(*) from public.velocidade_leituras x where x.situacao in ('pedida', 'lendo')) >= 4 then
      return jsonb_build_object('ok', false, 'erro', 'ocupado');
    end if;
    insert into public.velocidade_leituras (login_ixc_id, pedido_por, tipo, usuario)
    values (coalesce(v_ixc, ''), v_uid, 'velocidade', v_usuario) returning * into s;
    perform realtime.send(jsonb_build_object('id', s.id), 'pedido', m.topico, false);
  end if;
  return jsonb_build_object('ok', true, 'id', s.id, 'canal', 'velocidade:' || s.canal, 'plano', v_plano, 'segundos', 300, 'ixc_id', v_ixc);
end;
$$;

-- ---------- parte 5: quem chama o quê ----------
revoke all on function public.velocidade_gestor(), public.medidor_testar(), public.medidor_codigo(text),
  public.velocidade_clientes(), public.velocidade_pedir_usuario(text) from public, anon, authenticated;
grant execute on function public.medidor_testar(), public.medidor_codigo(text), public.velocidade_clientes(),
  public.velocidade_pedir_usuario(text) to authenticated;
