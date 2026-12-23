-- NexoPonto: a base sai do texto único (ponto_base) e passa a ser gravada por empresa, em partes.
--
--   ponto_empresas        uma linha por empresa, com a versão atual (é a trava de edição simultânea)
--   ponto_partes          o conteúdo atual: cadastro, um registro por dia, por mês fechado e por lote
--   ponto_versoes         cada gravação: quem, quando e o que mudou, na ordem
--   ponto_versoes_partes  o conteúdo de cada parte em cada versão (é o que permite voltar no tempo)
--   ponto_acessos         empresas liberadas por usuário (sem linha = todas)
--
-- Ninguém lê nem grava direto nas tabelas: RLS ligado e sem política. Tudo passa pelas funções, que
-- conferem o acesso e registram o autor. Nenhuma função apaga histórico: restaurar grava uma versão nova.
-- Aplicado em produção como movione_ponto_partes_1 a _4 (cada bloco "-- [n]" é uma migração) e _5_abrir
-- (ponto_abrir com em_partes e removidas).

-- [1] tabelas -----------------------------------------------------------------------------------
create table if not exists public.ponto_empresas (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  nome text not null check (btrim(nome) <> ''),
  versao bigint not null check (versao > 0),
  criada_em timestamptz not null default now(),
  alterado_em timestamptz not null default now(),
  alterado_por uuid,
  alterado_nome text,
  removida_em timestamptz
);

-- json (e não jsonb) de propósito: preserva a ordem dos campos, de que o "desfazer lote" depende.
create table if not exists public.ponto_partes (
  empresa text not null references public.ponto_empresas (id),
  chave text not null check (chave ~ '^(cadastro|valores|auditoria|fechado:[0-9]{4}-[0-9]{2}|(dia|orig):[0-9]{4}-[0-9]{2}-[0-9]{2}|lote:[A-Za-z0-9-]{1,64})$'),
  versao bigint not null,
  dados json,
  primary key (empresa, chave)
);
comment on column public.ponto_partes.dados is 'null = parte que existiu e ficou vazia';

create table if not exists public.ponto_versoes (
  empresa text not null references public.ponto_empresas (id),
  versao bigint not null,
  em timestamptz not null default now(),
  por uuid,
  nome text not null,
  origem text not null default 'edicao' check (origem in ('edicao', 'automatica', 'restauracao', 'backup')),
  textos text[] not null default '{}',
  chaves text[] not null default '{}',
  primary key (empresa, versao)
);

create table if not exists public.ponto_versoes_partes (
  empresa text not null,
  chave text not null,
  versao bigint not null,
  dados json,
  primary key (empresa, chave, versao),
  foreign key (empresa, versao) references public.ponto_versoes (empresa, versao)
);
create index if not exists ponto_versoes_partes_versao on public.ponto_versoes_partes (empresa, versao);

create table if not exists public.ponto_acessos (
  usuario uuid primary key,
  empresas jsonb check (empresas is null or jsonb_typeof(empresas) = 'object'),
  alterado_em timestamptz not null default now(),
  alterado_por uuid
);

alter table public.ponto_empresas enable row level security;
alter table public.ponto_partes enable row level security;
alter table public.ponto_versoes enable row level security;
alter table public.ponto_versoes_partes enable row level security;
alter table public.ponto_acessos enable row level security;

-- Aba antiga aberta em algum computador: não deixa gravar no texto único depois da mudança.
create or replace function public.ponto_revisao() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  if new.versao is distinct from old.versao + 1 then
    raise exception 'Versão do ponto desatualizada';
  end if;
  if public.ponto_em_partes() then
    raise exception 'O NexoPonto foi atualizado. Recarregue a página.';
  end if;
  new.alterado_em := now();
  new.alterado_por := auth.uid();
  return new;
end;
$$;

create or replace function public.ponto_em_partes() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.ponto_empresas);
$$;

-- [2] acesso e abertura -------------------------------------------------------------------------
-- Nível do usuário numa empresa: 'editar', 'ver' ou null. Com p_empresa null responde pelo conjunto
-- (quem só tem empresas escolhidas não cria empresa nova).
create or replace function public.ponto_nivel(p_empresa text)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p.perfil = 'admin' then 'editar'
    when p.perfil not in ('operador', 'visualizador')
      or jsonb_typeof(p.modulos) is distinct from 'array' or not (p.modulos ? 'ponto') then null
    when a.empresas is not null and not coalesce(a.empresas ? p_empresa, false) then null
    when p.perfil = 'operador' and not coalesce(p.modulos_ver ? 'ponto', false)
      and coalesce(a.empresas ->> p_empresa, 'editar') = 'editar' then 'editar'
    else 'ver' end
  from public.perfis p
  left join public.ponto_acessos a on a.usuario = p.id
  where p.id = (select auth.uid());
$$;

-- Valor da hora de cada pessoa: só para quem também abre o Contas a Pagar e Receber.
create or replace function public.ponto_ve_valores()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.ponto_permitido('ver') and exists (
    select 1 from public.perfis p where p.id = (select auth.uid())
      and (p.perfil = 'admin' or (jsonb_typeof(p.modulos) = 'array' and p.modulos ? 'contas')));
$$;

-- Abre o ponto. p_conhecidas = {"<empresa>": versão que a tela já tem}: devolve só o que mudou depois dela.
create or replace function public.ponto_abrir(p_conhecidas jsonb default '{}'::jsonb)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_valores boolean;
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  v_valores := public.ponto_ve_valores();
  return json_build_object(
    'agora', now(),
    'pode_criar', coalesce(public.ponto_nivel(null) = 'editar', false),
    've_valores', v_valores,
    'em_partes', public.ponto_em_partes(),
    -- restaurar um backup pode trazer de volta uma empresa removida: a gravação continua da versão dela
    'removidas', case when public.is_admin() then coalesce((
      select json_object_agg(x.id, x.versao) from public.ponto_empresas x where x.removida_em is not null), '{}'::json) end,
    'empresas', coalesce((
      select json_agg(json_build_object(
        'id', e.id, 'nome', e.nome, 'versao', e.versao, 'nivel', e.nivel,
        'em', e.alterado_em, 'por', e.alterado_nome,
        'partes', coalesce((
          select json_object_agg(p.chave, p.dados order by p.chave)
          from public.ponto_partes p
          where p.empresa = e.id and p.versao > e.conhecida
            and (e.conhecida > 0 or p.dados is not null)
            and (v_valores or p.chave <> 'valores')), '{}'::json),
        'novas', case when e.conhecida > 0 and e.versao > e.conhecida then (
          select json_agg(json_build_object('versao', v.versao, 'em', v.em, 'nome', v.nome,
            'eu', v.por is not distinct from (select auth.uid()), 'textos', v.textos) order by v.versao)
          from public.ponto_versoes v where v.empresa = e.id and v.versao > e.conhecida) end
      ) order by e.criada_em, e.id)
      from (
        select x.*, public.ponto_nivel(x.id) as nivel,
          case when p_conhecidas ->> x.id ~ '^[0-9]{1,18}$' then (p_conhecidas ->> x.id)::bigint else 0 end as conhecida
        from public.ponto_empresas x where x.removida_em is null
      ) e where e.nivel is not null
    ), '[]'::json),
    'legado', case when not public.ponto_em_partes()
      then (select b.dados::json from public.ponto_base b where b.id = 1 and b.versao > 0) end
  );
end;
$$;

-- Conferência leve de minuto em minuto: a versão e o nível de cada empresa que o usuário alcança.
create or replace function public.ponto_versoes_atuais()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  return coalesce((
    select json_object_agg(e.id, json_build_object('versao', e.versao, 'nivel', public.ponto_nivel(e.id)))
    from public.ponto_empresas e
    where e.removida_em is null and public.ponto_nivel(e.id) is not null), '{}'::json);
end;
$$;

-- [3] gravação ----------------------------------------------------------------------------------
-- p_mudancas = [{ empresa, versao (a que a tela tinha; 0 = nova), nome, textos: [...],
--                 partes: { chave: conteúdo ou null }, inicial?, removida? }]
-- Grava tudo ou nada. Se alguém gravou antes, devolve { conflito: true } e não muda nada: a tela
-- busca o que mudou, junta com a alteração dela e tenta de novo.
create or replace function public.ponto_gravar(p_mudancas json, p_origem text default 'edicao')
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_servico boolean := coalesce((select auth.role()), '') = 'service_role';
  v_admin boolean := public.is_admin();
  v_valores boolean;
  v_nome text;
  v_atual public.ponto_empresas%rowtype;
  v_id text;
  v_de bigint;
  v_mes text;
  v_nova boolean := false;
  m json;
begin
  if p_mudancas is null or json_typeof(p_mudancas) <> 'array' or json_array_length(p_mudancas) = 0 then
    raise exception 'Nada para gravar.' using errcode = '22023';
  end if;
  if p_origem is null or p_origem not in ('edicao', 'automatica', 'backup')
     or (p_origem = 'automatica' and not v_servico) then
    raise exception 'Origem inválida.' using errcode = '22023';
  end if;
  if v_servico then
    v_nome := 'MoviOne (automático)';
    v_valores := false;
  else
    if not public.ponto_permitido('editar') then
      raise exception 'Seu acesso é de consulta.' using errcode = '42501';
    end if;
    if p_origem = 'backup' and not v_admin then
      raise exception 'Só o administrador restaura um backup.' using errcode = '42501';
    end if;
    v_valores := public.ponto_ve_valores();
    select coalesce(nullif(btrim(p.nome), ''), p.email, 'Usuário') into v_nome from public.perfis p where p.id = v_uid;
  end if;

  -- empresa nova: uma gravação por vez, senão duas pessoas abrem a base vazia e criam duas
  if exists (select 1 from json_array_elements(p_mudancas) x where coalesce((x ->> 'versao')::bigint, 0) = 0) then
    perform pg_advisory_xact_lock(hashtext('ponto_empresas'));
  end if;
  perform 1 from public.ponto_empresas e
    where e.id in (select x ->> 'empresa' from json_array_elements(p_mudancas) x)
    order by e.id for update;

  -- confere tudo antes de escrever a primeira linha
  for m in select x from json_array_elements(p_mudancas) x loop
    v_id := m ->> 'empresa';
    v_de := coalesce((m ->> 'versao')::bigint, 0);
    if v_id is null or json_typeof(m -> 'partes') is distinct from 'object' then
      raise exception 'Alteração inválida.' using errcode = '22023';
    end if;
    select * into v_atual from public.ponto_empresas e where e.id = v_id;
    v_nova := not found;
    if v_nova then
      if v_de <> 0 then
        return json_build_object('conflito', true);
      end if;
      if not v_servico and public.ponto_nivel(null) is distinct from 'editar' then
        raise exception 'Seu acesso não permite criar empresas.' using errcode = '42501';
      end if;
      if coalesce((m ->> 'inicial')::boolean, false) and public.ponto_em_partes() then
        return json_build_object('conflito', true, 'iniciada', true);
      end if;
      if json_typeof(m -> 'partes' -> 'cadastro') is distinct from 'object' then
        raise exception 'Cadastro da empresa ausente.' using errcode = '22023';
      end if;
    else
      if not v_servico and public.ponto_nivel(v_id) is distinct from 'editar' then
        raise exception 'Seu acesso a esta empresa é de consulta.' using errcode = '42501';
      end if;
      if v_atual.versao <> v_de then
        return json_build_object('conflito', true);
      end if;
      if json_typeof(m -> 'partes' -> 'cadastro') = 'null' then
        raise exception 'O cadastro da empresa não pode ficar vazio.' using errcode = '22023';
      end if;
    end if;
    if coalesce((m ->> 'removida')::boolean, false) and not v_admin then
      raise exception 'Só o administrador retira uma empresa.' using errcode = '42501';
    end if;
    if json_typeof(m -> 'partes' -> 'valores') is not null and not v_valores then
      raise exception 'Seu acesso não inclui os valores por hora.' using errcode = '42501';
    end if;
    -- mês fechado: só muda junto com a reabertura
    if p_origem <> 'backup' then
      select substr(k, strpos(k, ':') + 1, 7) into v_mes
      from json_object_keys(m -> 'partes') k
      where k ~ '^(dia|orig):'
        and json_typeof(m -> 'partes' -> ('fechado:' || substr(k, strpos(k, ':') + 1, 7))) is null
        and exists (select 1 from public.ponto_partes p where p.empresa = v_id
          and p.chave = 'fechado:' || substr(k, strpos(k, ':') + 1, 7) and p.dados is not null)
      limit 1;
      if v_mes is not null then
        raise exception 'A competência %/% está fechada. Reabra em Fechamento para alterar.', right(v_mes, 2), left(v_mes, 4)
          using errcode = '22023';
      end if;
    end if;
  end loop;

  for m in select x from json_array_elements(p_mudancas) x loop
    v_id := m ->> 'empresa';
    v_de := coalesce((m ->> 'versao')::bigint, 0);
    if v_de = 0 then
      insert into public.ponto_empresas (id, nome, versao, alterado_por, alterado_nome)
      values (v_id, left(btrim(coalesce(nullif(btrim(m ->> 'nome'), ''), 'Empresa')), 200), 1, v_uid, v_nome);
    else
      update public.ponto_empresas e set versao = v_de + 1, alterado_em = now(), alterado_por = v_uid, alterado_nome = v_nome,
        nome = left(coalesce(nullif(btrim(m ->> 'nome'), ''), e.nome), 200),
        removida_em = case when coalesce((m ->> 'removida')::boolean, false) then now() end
      where e.id = v_id;
    end if;
    insert into public.ponto_versoes (empresa, versao, por, nome, origem, textos, chaves)
    values (v_id, v_de + 1, v_uid, v_nome, p_origem,
      coalesce((select array_agg(left(t.v, 600) order by t.n)
        from json_array_elements_text(coalesce(m -> 'textos', '[]'::json)) with ordinality t(v, n) where t.n <= 300), '{}'),
      coalesce((select array_agg(k order by k) from json_object_keys(m -> 'partes') k), '{}'));
    insert into public.ponto_versoes_partes (empresa, chave, versao, dados)
    select v_id, x.key, v_de + 1, case when json_typeof(x.value) <> 'null' then x.value end
    from json_each(m -> 'partes') x;
    insert into public.ponto_partes (empresa, chave, versao, dados)
    select v.empresa, v.chave, v.versao, v.dados from public.ponto_versoes_partes v
    where v.empresa = v_id and v.versao = v_de + 1
    on conflict (empresa, chave) do update set versao = excluded.versao, dados = excluded.dados;
  end loop;

  return json_build_object('ok', true, 'em', now(), 'nome', v_nome, 'empresas', (
    select json_object_agg(e.id, e.versao) from public.ponto_empresas e
    where e.id in (select x ->> 'empresa' from json_array_elements(p_mudancas) x)));
end;
$$;

-- [4] histórico, restauração e acesso por empresa -----------------------------------------------
create or replace function public.ponto_historico(p_empresa text, p_antes bigint default null, p_limite integer default 60)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.ponto_nivel(p_empresa) is null then
    raise exception 'Sem acesso a esta empresa.' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object('versao', v.versao, 'em', v.em, 'nome', v.nome, 'origem', v.origem,
      'textos', v.textos) order by v.versao desc)
    from (
      select * from public.ponto_versoes h
      where h.empresa = p_empresa and (p_antes is null or h.versao < p_antes)
      order by h.versao desc limit least(greatest(coalesce(p_limite, 60), 1), 5000)
    ) v), '[]'::json);
end;
$$;

-- A empresa como estava logo depois da versão pedida.
create or replace function public.ponto_versao(p_empresa text, p_versao bigint)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() is not true then
    raise exception 'Só o administrador consulta versões anteriores.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.ponto_versoes v where v.empresa = p_empresa and v.versao = p_versao) then
    raise exception 'Versão não encontrada.' using errcode = '22023';
  end if;
  return (
    select json_build_object('empresa', p_empresa, 'versao', v.versao, 'em', v.em, 'nome', v.nome, 'partes', (
      select json_object_agg(a.chave, a.dados order by a.chave) from (
        select distinct on (vp.chave) vp.chave, vp.dados from public.ponto_versoes_partes vp
        where vp.empresa = p_empresa and vp.versao <= p_versao
        order by vp.chave, vp.versao desc) a
      where a.dados is not null))
    from public.ponto_versoes v where v.empresa = p_empresa and v.versao = p_versao);
end;
$$;

-- Volta a empresa para uma versão anterior gravando uma versão nova por cima. O histórico continua inteiro.
create or replace function public.ponto_restaurar(p_empresa text, p_para bigint, p_de bigint)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_atual bigint;
  v_nome text;
  v_alvo public.ponto_versoes%rowtype;
begin
  if public.is_admin() is not true then
    raise exception 'Só o administrador restaura uma versão.' using errcode = '42501';
  end if;
  select e.versao into v_atual from public.ponto_empresas e where e.id = p_empresa for update;
  if v_atual is null then
    raise exception 'Empresa não encontrada.' using errcode = '22023';
  end if;
  if v_atual <> p_de then
    return json_build_object('conflito', true);
  end if;
  select * into v_alvo from public.ponto_versoes v where v.empresa = p_empresa and v.versao = p_para and p_para < v_atual;
  if not found then
    raise exception 'Escolha uma versão anterior à atual.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(p.nome), ''), p.email, 'Usuário') into v_nome from public.perfis p where p.id = (select auth.uid());

  insert into public.ponto_versoes (empresa, versao, por, nome, origem, textos)
  values (p_empresa, v_atual + 1, (select auth.uid()), v_nome, 'restauracao',
    array['Base restaurada para ' || to_char(v_alvo.em at time zone 'America/Fortaleza', 'DD/MM/YYYY HH24:MI') || ' (alteração de ' || v_alvo.nome || ')']);
  insert into public.ponto_versoes_partes (empresa, chave, versao, dados)
  select p_empresa, coalesce(a.chave, t.chave), v_atual + 1, t.dados
  from (select p.chave, p.dados from public.ponto_partes p where p.empresa = p_empresa) a
  full join (
    select distinct on (vp.chave) vp.chave, vp.dados from public.ponto_versoes_partes vp
    where vp.empresa = p_empresa and vp.versao <= p_para
    order by vp.chave, vp.versao desc) t on t.chave = a.chave
  where a.dados::text is distinct from t.dados::text;
  if not found then
    raise exception 'A base já está igual a esta versão.' using errcode = '22023';
  end if;
  update public.ponto_versoes v set chaves = (select array_agg(x.chave order by x.chave) from public.ponto_versoes_partes x
    where x.empresa = p_empresa and x.versao = v_atual + 1) where v.empresa = p_empresa and v.versao = v_atual + 1;
  insert into public.ponto_partes (empresa, chave, versao, dados)
  select x.empresa, x.chave, x.versao, x.dados from public.ponto_versoes_partes x
  where x.empresa = p_empresa and x.versao = v_atual + 1
  on conflict (empresa, chave) do update set versao = excluded.versao, dados = excluded.dados;
  update public.ponto_empresas e set versao = v_atual + 1, alterado_em = now(), alterado_por = (select auth.uid()), alterado_nome = v_nome,
    nome = coalesce((select left(nullif(btrim(p.dados ->> 'name'), ''), 200) from public.ponto_partes p
      where p.empresa = p_empresa and p.chave = 'cadastro'), e.nome)
  where e.id = p_empresa;
  return json_build_object('ok', true, 'versao', v_atual + 1);
end;
$$;

create or replace function public.ponto_acessos_lista()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() is not true then
    raise exception 'Acesso restrito à administração.' using errcode = '42501';
  end if;
  return json_build_object(
    'empresas', coalesce((select json_agg(json_build_object('id', e.id, 'nome', e.nome) order by e.nome)
      from public.ponto_empresas e where e.removida_em is null), '[]'::json),
    'acessos', coalesce((select json_object_agg(a.usuario, a.empresas) from public.ponto_acessos a
      where a.empresas is not null), '{}'::json));
end;
$$;

-- p_empresas null = todas as empresas; {"<empresa>": "ver" ou "editar"} = só as escolhidas.
create or replace function public.ponto_acessos_definir(p_usuario uuid, p_empresas jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if public.is_admin() is not true then
    raise exception 'Acesso restrito à administração.' using errcode = '42501';
  end if;
  if p_empresas is not null and jsonb_typeof(p_empresas) = 'null' then
    p_empresas := null;
  end if;
  if p_empresas is not null then
    if jsonb_typeof(p_empresas) <> 'object' or p_empresas = '{}'::jsonb then
      raise exception 'Escolha pelo menos uma empresa ou libere todas.' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_each(p_empresas) x
        where x.value not in ('"ver"'::jsonb, '"editar"'::jsonb)
          or not exists (select 1 from public.ponto_empresas e where e.id = x.key)) then
      raise exception 'Permissão inválida.' using errcode = '22023';
    end if;
  end if;
  if not exists (select 1 from public.perfis p where p.id = p_usuario and p.perfil in ('operador', 'visualizador')) then
    raise exception 'Usuário não encontrado.' using errcode = '22023';
  end if;
  insert into public.ponto_acessos (usuario, empresas, alterado_por) values (p_usuario, p_empresas, (select auth.uid()))
  on conflict (usuario) do update set empresas = excluded.empresas, alterado_em = now(), alterado_por = excluded.alterado_por;
end;
$$;
