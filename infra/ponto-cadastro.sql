-- NexoPonto e moviTec: o cadastro do funcionário e o do técnico andam juntos.
-- Depende de ponto-partes.sql e ponto-integracao.sql (roda depois deles).
--
--   técnico novo ou reativado em Técnicos   vira funcionário no ponto, já vinculado e "a completar"
--   nome ou telefone mudado em Técnicos     muda no cadastro do funcionário
--   telefone mudado no NexoPonto            muda em Técnicos (é o número do lembrete por WhatsApp)
--   rescisão informada no NexoPonto         bloqueia o moviTec no dia seguinte
--   técnico inativo                         não entra no moviTec: o login fica suspenso até reativar
--
-- O vínculo continua em movitecLinks, no cadastro da empresa. Cada mudança no cadastro feita por aqui é
-- uma versão nova no Histórico do NexoPonto, com o nome de quem mexeu em Técnicos. Se algo falhar, o
-- técnico é salvo do mesmo jeito: o erro vira aviso no log do banco e o NexoPonto mostra o que ficou
-- para alinhar.
-- Aplicado em produção como movione_ponto_cadastro_1 a _6 (cada bloco "-- [n]" é uma migração) e _7
-- (ponto_tecnicos com o último login).

-- [1] peças -------------------------------------------------------------------------------------
-- Troca um campo sem mexer na ordem dos outros: a tela compara as partes pelo texto.
create or replace function public.ponto_json_com(p_obj json, p_campo text, p_valor json)
returns json language sql immutable set search_path = '' as $$
  select json_object_agg(z.k, z.v order by z.n) from (
    select x.key as k, case when x.key = p_campo then p_valor else x.value end as v, x.n
    from json_each(case when json_typeof(p_obj) = 'object' then p_obj else '{}'::json end) with ordinality x(key, value, n)
    union all
    select p_campo, p_valor, 1000000
    where json_typeof(p_obj) is distinct from 'object' or p_obj -> p_campo is null) z;
$$;

-- "José de Souza" e "JOSE SOUZA" são a mesma pessoa.
create or replace function public.ponto_nome_simples(p_nome text)
returns text language sql immutable set search_path = '' as $$
  select coalesce(string_agg(w, ' ' order by n), '')
  from regexp_split_to_table(regexp_replace(lower(translate(coalesce(p_nome, ''),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ', 'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn')),
    '[^a-z0-9 ]', ' ', 'g'), '\s+') with ordinality t(w, n)
  where w <> '' and w not in ('da', 'de', 'do', 'das', 'dos', 'e');
$$;

create or replace function public.ponto_digitos(p_texto text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(coalesce(p_texto, ''), '\D', '', 'g');
$$;

-- Grava o cadastro da empresa como uma versão nova. Quem chama já segurou a linha de ponto_empresas.
create or replace function public.ponto_gravar_cadastro(p_empresa text, p_cadastro json, p_textos text[])
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_nome text;
  v_versao bigint;
begin
  select coalesce(nullif(btrim(p.nome), ''), p.email) into v_nome from public.perfis p where p.id = v_uid;
  v_nome := coalesce(v_nome, 'MoviOne (automático)');
  update public.ponto_empresas e set versao = e.versao + 1, alterado_em = now(), alterado_por = v_uid, alterado_nome = v_nome
  where e.id = p_empresa and e.removida_em is null
  returning e.versao into v_versao;
  if v_versao is null then return null; end if;
  insert into public.ponto_versoes (empresa, versao, por, nome, origem, textos, chaves)
  values (p_empresa, v_versao, v_uid, v_nome, 'automatica', p_textos, array['cadastro']);
  insert into public.ponto_versoes_partes (empresa, chave, versao, dados) values (p_empresa, 'cadastro', v_versao, p_cadastro);
  update public.ponto_partes p set versao = v_versao, dados = p_cadastro where p.empresa = p_empresa and p.chave = 'cadastro';
  return v_versao;
end;
$$;

-- [2] técnico → funcionário ---------------------------------------------------------------------
-- Garante o cadastro do técnico no ponto. Só cria ou vincula quando não há dúvida; senão responde
-- 'parecido' (há alguém com nome parecido) ou 'varias_empresas', e a escolha fica para a tela.
create or replace function public.ponto_tecnico_registrar(p_tecnico bigint)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.campo_tecnicos%rowtype;
  v_ref text := 'movitec:' || p_tecnico;
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_empresa text;
  v_c json;
  v_simples text;
  v_iguais integer;
  v_parecidos integer;
  v_pessoa json;
  v_criar boolean;
  v_codigo bigint;
  v_inicio date;
  v_fechado text;
begin
  select * into t from public.campo_tecnicos x where x.id = p_tecnico;
  if not found or coalesce(t.status, 'ativo') = 'inativo' then return 'inativo'; end if;
  if exists (select 1 from public.ponto_empresas e join public.ponto_partes p on p.empresa = e.id and p.chave = 'cadastro'
             where e.removida_em is null and p.dados::jsonb -> 'movitecLinks' ? v_ref) then
    return 'ja';
  end if;
  if (select count(*) from public.ponto_empresas e where e.removida_em is null) <> 1 then
    return case when exists (select 1 from public.ponto_empresas e where e.removida_em is null) then 'varias_empresas' else 'sem_empresa' end;
  end if;
  select e.id into v_empresa from public.ponto_empresas e where e.removida_em is null for update;
  select p.dados into v_c from public.ponto_partes p where p.empresa = v_empresa and p.chave = 'cadastro';
  if v_c::jsonb -> 'movitecLinks' ? v_ref then return 'ja'; end if;

  v_simples := public.ponto_nome_simples(t.nome);
  select count(*) filter (where s.nome = v_simples and s.vale), count(*), (array_agg(s.x) filter (where s.nome = v_simples and s.vale))[1]
    into v_iguais, v_parecidos, v_pessoa
  from (
    select x, public.ponto_nome_simples(x ->> 'name') as nome,
      coalesce(x ->> 'end', '') = '' or x ->> 'end' >= to_char(v_hoje, 'YYYY-MM-DD') as vale
    from json_array_elements(v_c -> 'people') x
    where not exists (select 1 from jsonb_each(coalesce(v_c::jsonb -> 'movitecLinks', '{}'::jsonb)) l where l.value ->> 'id' = x ->> 'id')) s
  where string_to_array(s.nome, ' ') <@ string_to_array(v_simples, ' ') or string_to_array(s.nome, ' ') @> string_to_array(v_simples, ' ');
  if v_parecidos > 1 or v_parecidos <> v_iguais then return 'parecido'; end if;

  v_criar := v_pessoa is null;
  if v_criar then
    select coalesce(max((x ->> 'code')::bigint), 0) + 1 into v_codigo
    from json_array_elements(v_c -> 'people') x where x ->> 'code' ~ '^\d{1,9}$';
    select least(v_hoje, min((b.em at time zone 'America/Fortaleza')::date)) into v_inicio from public.ponto_batidas b where b.tecnico_id = p_tecnico;
    select max(substr(p.chave, 9)) into v_fechado from public.ponto_partes p
    where p.empresa = v_empresa and p.chave like 'fechado:%' and p.dados is not null;
    if v_fechado >= to_char(v_inicio, 'YYYY-MM') then
      v_inicio := ((v_fechado || '-01')::date + interval '1 month')::date;
    end if;
    -- "provisional": conta as batidas, mas falta, extra e banco só depois de alguém conferir admissão e escala
    v_pessoa := json_build_object('id', gen_random_uuid()::text, 'name', left(btrim(t.nome), 120),
      'code', case when v_codigo > 9999 then v_codigo::text else lpad(v_codigo::text, 4, '0') end,
      'cpf', '', 'pis', '', 'start', to_char(v_inicio, 'YYYY-MM-DD'), 'end', '', 'dept', '', 'sector', '',
      'role', 'Técnico de campo', 'cost', '', 'scale', '', 'holidays', true,
      'email', coalesce((select u.email from public.perfis u where u.id = t.user_id), ''),
      'phone', coalesce(btrim(t.telefone), ''), 'notes', '', 'provisional', true);
    v_c := public.ponto_json_com(v_c, 'people', (select json_agg(z.v order by z.n) from (
      select x.v, x.n from json_array_elements(v_c -> 'people') with ordinality x(v, n) union all select v_pessoa, 1000000) z));
  elsif public.ponto_digitos(t.telefone) <> '' then
    v_c := public.ponto_json_com(v_c, 'people', (select json_agg(case when x.v ->> 'id' = v_pessoa ->> 'id'
      then public.ponto_json_com(x.v, 'phone', to_json(btrim(t.telefone))) else x.v end order by x.n)
      from json_array_elements(v_c -> 'people') with ordinality x(v, n)));
  end if;
  v_c := public.ponto_json_com(v_c, 'movitecLinks', public.ponto_json_com(v_c -> 'movitecLinks', v_ref,
    json_build_object('id', v_pessoa ->> 'id', 'label', left(btrim(t.nome), 120))));
  perform public.ponto_gravar_cadastro(v_empresa, v_c, case when v_criar
    then array['Técnico do moviTec cadastrado no ponto · ' || t.nome, 'Cadastro · funcionário · ' || (v_pessoa ->> 'name')]
    else array['Vínculo com o moviTec · ' || t.nome || ' → ' || (v_pessoa ->> 'name')] end);
  return case when v_criar then 'criado' else 'vinculado' end;
end;
$$;

-- Nome e telefone mudados em Técnicos. O nome completo digitado no NexoPonto não é trocado pelo apelido.
create or replace function public.ponto_tecnico_atualizar(p_tecnico bigint, p_nome_antes text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.campo_tecnicos%rowtype;
  v_ref text := 'movitec:' || p_tecnico;
  v_empresa text;
  v_c json;
  v_pessoa json;
  v_id text;
  v_textos text[];
begin
  select * into t from public.campo_tecnicos x where x.id = p_tecnico;
  for v_empresa in
    select e.id from public.ponto_empresas e join public.ponto_partes p on p.empresa = e.id and p.chave = 'cadastro'
    where e.removida_em is null and p.dados::jsonb -> 'movitecLinks' ? v_ref order by e.id for update of e
  loop
    select p.dados into v_c from public.ponto_partes p where p.empresa = v_empresa and p.chave = 'cadastro';
    v_id := v_c -> 'movitecLinks' -> v_ref ->> 'id';
    select x into v_pessoa from json_array_elements(v_c -> 'people') x where x ->> 'id' = v_id;
    continue when v_pessoa is null;
    v_textos := '{}';
    if v_c -> 'movitecLinks' -> v_ref ->> 'label' is distinct from left(btrim(t.nome), 120) then
      v_c := public.ponto_json_com(v_c, 'movitecLinks', public.ponto_json_com(v_c -> 'movitecLinks', v_ref,
        json_build_object('id', v_id, 'label', left(btrim(t.nome), 120))));
      v_textos := v_textos || ('Nome do técnico no moviTec · ' || t.nome);
      if public.ponto_nome_simples(v_pessoa ->> 'name') = public.ponto_nome_simples(p_nome_antes) then
        v_textos := v_textos || ('Nome do funcionário · ' || (v_pessoa ->> 'name') || ' → ' || t.nome);
        v_pessoa := public.ponto_json_com(v_pessoa, 'name', to_json(left(btrim(t.nome), 120)));
      end if;
    end if;
    if public.ponto_digitos(v_pessoa ->> 'phone') <> public.ponto_digitos(t.telefone) then
      v_pessoa := public.ponto_json_com(v_pessoa, 'phone', to_json(coalesce(btrim(t.telefone), '')));
      v_textos := v_textos || ('Telefone mudado em Técnicos · ' || (v_pessoa ->> 'name'));
    end if;
    continue when cardinality(v_textos) = 0;
    v_c := public.ponto_json_com(v_c, 'people', (select json_agg(case when x.v ->> 'id' = v_id then v_pessoa else x.v end order by x.n)
      from json_array_elements(v_c -> 'people') with ordinality x(v, n)));
    perform public.ponto_gravar_cadastro(v_empresa, v_c, v_textos);
  end loop;
end;
$$;

create or replace function public.ponto_tecnico_mudou() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or (coalesce(old.status, 'ativo') = 'inativo' and coalesce(new.status, 'ativo') <> 'inativo') then
    perform public.ponto_tecnico_registrar(new.id);
  end if;
  if tg_op = 'UPDATE' and (old.nome, old.telefone) is distinct from (new.nome, new.telefone) then
    perform public.ponto_tecnico_atualizar(new.id, old.nome);
  end if;
  return null;
exception when others then
  raise warning 'NexoPonto: o técnico % foi salvo, mas o cadastro do ponto não acompanhou: %', new.id, sqlerrm;
  return null;
end;
$$;
create or replace trigger ponto_tecnico_mudou after insert or update of nome, telefone, status on public.campo_tecnicos
  for each row execute function public.ponto_tecnico_mudou();

-- [3] acesso ao moviTec -------------------------------------------------------------------------
-- O moviTec usa dezenas de tabelas e funções; em vez de uma trava em cada uma, técnico inativo não tem
-- sessão: o login fica suspenso até alguém reativar. Só mexe em login de perfil técnico e só desfaz a
-- suspensão feita aqui (a data de 2999 é a marca dela).
create or replace function public.movitec_acesso_conferir(p_usuario uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  c_marca constant timestamptz := '2999-12-31 00:00:00+00';
begin
  if exists (select 1 from public.perfis p where p.id = p_usuario and p.perfil = 'tecnico')
     and exists (select 1 from public.campo_tecnicos t where t.user_id = p_usuario)
     and not exists (select 1 from public.campo_tecnicos t where t.user_id = p_usuario and coalesce(t.status, 'ativo') <> 'inativo') then
    update auth.users u set banned_until = c_marca where u.id = p_usuario and coalesce(u.banned_until, now()) <= now();
  else
    update auth.users u set banned_until = null where u.id = p_usuario and u.banned_until = c_marca;
  end if;
end;
$$;

create or replace function public.movitec_acesso_mudou() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'perfis' then
    perform public.movitec_acesso_conferir(new.id);
    return null;
  end if;
  perform public.movitec_acesso_conferir(new.user_id);
  if tg_op = 'UPDATE' and old.user_id is distinct from new.user_id then
    perform public.movitec_acesso_conferir(old.user_id);
  end if;
  return null;
exception when others then
  raise warning 'moviTec: o acesso do técnico não acompanhou a mudança: %', sqlerrm;
  return null;
end;
$$;
create or replace trigger movitec_acesso_mudou after insert or update of status, user_id on public.campo_tecnicos
  for each row execute function public.movitec_acesso_mudou();
-- técnico inativo que passa a usar o MoviOne no escritório volta a entrar
create or replace trigger movitec_acesso_mudou after update of perfil on public.perfis
  for each row when (old.perfil is distinct from new.perfil and 'tecnico' in (old.perfil, new.perfil))
  execute function public.movitec_acesso_mudou();

-- Bloqueia ou libera e deixa quem, quando e por quê na auditoria do MoviOne.
create or replace function public.movitec_acesso_mudar(p_tecnico bigint, p_liberar boolean, p_motivo text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_nome text;
begin
  update public.campo_tecnicos t set status = case when p_liberar then 'ativo' else 'inativo' end
  where t.id = p_tecnico and (coalesce(t.status, 'ativo') <> 'inativo') <> p_liberar
  returning t.nome into v_nome;
  if v_nome is null then return false; end if;
  insert into public.auditoria (usuario_id, usuario_nome, usuario_email, acao, modulo, registro_tabela, registro_id, detalhe)
  select v_uid, coalesce(nullif(btrim(p.nome), ''), p.email, 'MoviOne (automático)'), p.email,
    case when p_liberar then 'liberacao_acesso' else 'bloqueio_acesso' end, 'Técnicos', 'campo_tecnicos', p_tecnico::text,
    left(v_nome || ' · acesso ao moviTec ' || case when p_liberar then 'liberado' else 'bloqueado' end || ' · ' || p_motivo, 500)
  from (select 1) x left join public.perfis p on p.id = v_uid;
  return true;
end;
$$;

-- [4] funcionário → técnico ---------------------------------------------------------------------
create or replace function public.ponto_cadastro_mudou() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hoje text := to_char(now() at time zone 'America/Fortaleza', 'YYYY-MM-DD');
  v_edicao boolean;
  l record;
begin
  if new.dados is null or json_typeof(new.dados -> 'movitecLinks') is distinct from 'object'
     or (tg_op = 'UPDATE' and new.dados::text = old.dados::text) then
    return null;
  end if;
  select v.origem = 'edicao' into v_edicao from public.ponto_versoes v where v.empresa = new.empresa and v.versao = new.versao;
  for l in
    select substr(k.key, 9)::bigint as tecnico, n.x ->> 'phone' as telefone, n.x ->> 'end' as fim,
      a.x is not null as tinha, a.x ->> 'phone' as telefone_antes, a.x ->> 'end' as fim_antes
    from json_each(new.dados -> 'movitecLinks') k
    join json_array_elements(new.dados -> 'people') n(x) on n.x ->> 'id' = k.value ->> 'id'
    -- como a pessoa estava, se já era deste técnico
    left join lateral (select p.x from json_array_elements(case when tg_op = 'UPDATE' then old.dados -> 'people' end) p(x)
      where p.x ->> 'id' = k.value ->> 'id' and old.dados -> 'movitecLinks' -> k.key ->> 'id' = k.value ->> 'id') a on true
    where k.key ~ '^movitec:\d{1,18}$'
  loop
    -- voltar a uma versão antiga nunca apaga o telefone que está em Técnicos
    if public.ponto_digitos(l.telefone) <> public.ponto_digitos(l.telefone_antes)
       and (public.ponto_digitos(l.telefone) <> '' or (v_edicao and l.tinha)) then
      update public.campo_tecnicos t set telefone = nullif(btrim(l.telefone), '')
      where t.id = l.tecnico and public.ponto_digitos(t.telefone) <> public.ponto_digitos(l.telefone);
    end if;
    -- rescisão com data que já passou: o acesso cai agora; de hoje em diante, ponto_rescisoes cuida
    if v_edicao and l.tinha and coalesce(l.fim, '') <> '' and l.fim < v_hoje and l.fim is distinct from l.fim_antes then
      perform public.movitec_acesso_mudar(l.tecnico, false, 'rescisão em ' || to_char(l.fim::date, 'DD/MM/YYYY') || ' no NexoPonto');
    end if;
  end loop;
  return null;
exception when others then
  raise warning 'NexoPonto: o cadastro de % foi salvo, mas o de Técnicos não acompanhou: %', new.empresa, sqlerrm;
  return null;
end;
$$;
create or replace trigger ponto_cadastro_mudou after insert or update on public.ponto_partes
  for each row when (new.chave = 'cadastro') execute function public.ponto_cadastro_mudou();

-- Todo dia de madrugada: quem teve a rescisão ontem perde o acesso ao moviTec. Cada data é tratada uma
-- vez só, então quem for liberado de novo continua liberado.
alter table public.ponto_config add column if not exists acessos_dia date;
create or replace function public.ponto_rescisoes()
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_desde date;
  r record;
  n integer := 0;
begin
  select g.acessos_dia into v_desde from public.ponto_config g where g.id = 1 for update;
  if not found or v_desde >= v_hoje then return 0; end if;
  update public.ponto_config set acessos_dia = v_hoje where id = 1;
  for r in
    select substr(k.key, 9)::bigint as tecnico, x ->> 'end' as fim
    from public.ponto_empresas e
    join public.ponto_partes p on p.empresa = e.id and p.chave = 'cadastro'
    cross join lateral json_each(case when json_typeof(p.dados -> 'movitecLinks') = 'object' then p.dados -> 'movitecLinks' end) k
    join lateral json_array_elements(p.dados -> 'people') x on x ->> 'id' = k.value ->> 'id'
    where e.removida_em is null and k.key ~ '^movitec:\d{1,18}$'
      and x ->> 'end' >= to_char(coalesce(v_desde, v_hoje - 1), 'YYYY-MM-DD') and x ->> 'end' < to_char(v_hoje, 'YYYY-MM-DD')
  loop
    if public.movitec_acesso_mudar(r.tecnico, false, 'rescisão em ' || to_char(r.fim::date, 'DD/MM/YYYY') || ' no NexoPonto') then
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;

-- [5] telas -------------------------------------------------------------------------------------
-- Técnicos com o que interessa ao cadastro do funcionário: telefone, login e situação do acesso.
create or replace function public.ponto_tecnicos()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object('id', t.id, 'nome', t.nome, 'ativo', coalesce(t.status, 'ativo') <> 'inativo',
      'telefone', coalesce(t.telefone, ''), 'login', p.email,
      'notificacoes', exists (select 1 from public.campo_push_tec s where s.tecnico_id = t.id),
      -- acessos_log só existe desde 14/10/2026: antes disso vale o último login (o do técnico só abre o moviTec)
      'acesso_em', greatest((select max(a.criado_em) from public.acessos_log a
        where a.usuario_id = t.user_id and a.sistema = 'movitec' and a.evento in ('login', 'sessao')),
        case when p.perfil = 'tecnico' then u.last_sign_in_at end),
      'os_abertas', (select count(*) from public.campo_os o
        where o.tecnico_id = t.id and o.status in ('aberta', 'assumida', 'executando', 'andamento'))
      ) order by t.nome, t.id)
    from public.campo_tecnicos t left join public.perfis p on p.id = t.user_id left join auth.users u on u.id = t.user_id
    where public.ponto_ve_tecnico(t.id)), '[]'::json);
end;
$$;

-- Botão "Bloquear acesso" ou "Liberar acesso" do NexoPonto. Vale a regra da tela Técnicos: admin ou operador.
create or replace function public.ponto_tecnico_acesso(p_tecnico bigint, p_liberar boolean)
returns json language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('editar') or coalesce(public.meu_perfil(), '') not in ('admin', 'operador')
     or not public.ponto_ve_tecnico(p_tecnico) then
    raise exception 'Seu acesso não permite mudar o moviTec.' using errcode = '42501';
  end if;
  if p_liberar is null then
    raise exception 'Informe se é para liberar ou bloquear.' using errcode = '22023';
  end if;
  return json_build_object('mudou', public.movitec_acesso_mudar(p_tecnico, p_liberar, 'pelo NexoPonto'), 'ativo', p_liberar);
end;
$$;

-- "Trazer da equipe" passa a levar também o telefone e o e-mail de cada técnico.
create or replace function public.ponto_equipe()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('editar') then
    raise exception 'Seu acesso é de consulta.' using errcode = '42501';
  end if;
  return json_build_object(
    'tecnicos', coalesce((select json_agg(json_build_object('id', t.id, 'nome', t.nome,
      'ativo', coalesce(t.status, 'ativo') <> 'inativo', 'ixc', t.ixc_funcionario_id,
      'telefone', coalesce(t.telefone, ''), 'login', p.email) order by t.nome)
      from public.campo_tecnicos t left join public.perfis p on p.id = t.user_id where public.ponto_ve_tecnico(t.id)), '[]'::json),
    'ixc', coalesce((select json_agg(json_build_object('id', f.id, 'nome', f.nome, 'ativo', coalesce(f.ativo, false)) order by f.nome)
      from public.ixc_funcionarios f where btrim(coalesce(f.nome, '')) <> ''), '[]'::json));
end;
$$;

-- [6] permissões e agenda -------------------------------------------------------------------------
revoke execute on function public.ponto_json_com(json, text, json), public.ponto_nome_simples(text), public.ponto_digitos(text),
  public.ponto_gravar_cadastro(text, json, text[]), public.ponto_tecnico_registrar(bigint), public.ponto_tecnico_atualizar(bigint, text),
  public.ponto_tecnico_mudou(), public.ponto_cadastro_mudou(), public.ponto_rescisoes(), public.movitec_acesso_conferir(uuid),
  public.movitec_acesso_mudou(), public.movitec_acesso_mudar(bigint, boolean, text) from public, anon, authenticated;
revoke execute on function public.ponto_tecnicos(), public.ponto_tecnico_acesso(bigint, boolean) from public, anon;
grant execute on function public.ponto_tecnicos(), public.ponto_tecnico_acesso(bigint, boolean) to authenticated;

select cron.schedule('ponto-rescisoes', '10 4 * * *', 'select public.ponto_rescisoes();');  -- 01:10 em Fortaleza
-- quem já estava inativo em Técnicos também deixa de entrar
select public.movitec_acesso_conferir(t.user_id) from public.campo_tecnicos t where t.user_id is not null;
