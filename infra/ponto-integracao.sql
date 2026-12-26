-- NexoPonto ligado ao resto do MoviOne: técnicos, OS, moviTec ("Meu ponto"), avisos e financeiro.
-- Depende de ponto.sql, do ponto por selfie (ponto_batidas, ponto_permitido, ponto_tecnico_id) e de
-- ponto-partes.sql. Mesma regra de lá: tabelas fechadas, tudo passa pelas funções.
-- Aplicado em produção como movione_ponto_integracao_1 a _7 (cada bloco "-- [n]" é uma migração). O bloco [8],
-- com o que ele mudou nos outros, entrou depois, como movione_ponto_direto_1 a _4.

-- [1] vínculo funcionário × técnico -------------------------------------------------------------
-- O vínculo mora no cadastro da empresa: movitecLinks["movitec:<id do técnico>"] = { id: <funcionário>, label }.
create or replace function public.ponto_vinculo_tecnico(p_tecnico bigint)
returns table (empresa text, empresa_nome text, pessoa text)
language sql stable security definer set search_path = '' as $$
  select e.id, e.nome, p.dados::jsonb -> 'movitecLinks' -> ('movitec:' || p_tecnico) ->> 'id'
  from public.ponto_empresas e
  join public.ponto_partes p on p.empresa = e.id and p.chave = 'cadastro' and p.dados is not null
  where e.removida_em is null and p.dados::jsonb -> 'movitecLinks' ? ('movitec:' || p_tecnico)
    and (coalesce((select auth.role()), '') = 'service_role' or p_tecnico = public.ponto_tecnico_id()
      or public.ponto_nivel(e.id) is not null);
$$;

-- Quem tem acesso a todas as empresas vê todos os técnicos; quem tem empresas escolhidas, só os delas.
create or replace function public.ponto_ve_tecnico(p_tecnico bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.ponto_permitido('ver') and (
    public.is_admin()
    or not exists (select 1 from public.ponto_acessos a where a.usuario = (select auth.uid()) and a.empresas is not null)
    or exists (select 1 from public.ponto_vinculo_tecnico(p_tecnico)));
$$;

-- Para a tela Técnicos do MoviOne: quem é quem no ponto.
create or replace function public.ponto_vinculos()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object('tecnico_id', t.id, 'empresa', v.empresa, 'empresa_nome', v.empresa_nome, 'pessoa', v.pessoa,
      'nome', f.x ->> 'name', 'codigo', f.x ->> 'code', 'provisorio', coalesce((f.x ->> 'provisional')::boolean, false)) order by t.id)
    from public.campo_tecnicos t
    cross join lateral public.ponto_vinculo_tecnico(t.id) v
    left join lateral (
      select x from public.ponto_partes p, json_array_elements(p.dados -> 'people') x
      where p.empresa = v.empresa and p.chave = 'cadastro' and x ->> 'id' = v.pessoa limit 1) f on true
  ), '[]'::json);
end;
$$;

-- Para cadastrar funcionário a partir da equipe: técnicos do moviTec e funcionários do IXC (só nome e situação).
create or replace function public.ponto_equipe()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ponto_permitido('editar') then
    raise exception 'Seu acesso é de consulta.' using errcode = '42501';
  end if;
  return json_build_object(
    'tecnicos', coalesce((select json_agg(json_build_object('id', t.id, 'nome', t.nome,
      'ativo', coalesce(t.status, 'ativo') <> 'inativo', 'ixc', t.ixc_funcionario_id) order by t.nome)
      from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id)), '[]'::json),
    'ixc', coalesce((select json_agg(json_build_object('id', f.id, 'nome', f.nome, 'ativo', coalesce(f.ativo, false)) order by f.nome)
      from public.ixc_funcionarios f where btrim(coalesce(f.nome, '')) <> ''), '[]'::json));
end;
$$;

-- O necessário para contar pendências sem abrir a base inteira: cadastro, dias a partir de p_de e as
-- batidas do moviTec que ainda não entraram no ponto. Usado pelo selo do menu e pelos avisos.
create or replace function public.ponto_recente(p_de date)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_servico boolean := coalesce((select auth.role()), '') = 'service_role';
begin
  if not v_servico and not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  if p_de is null or p_de < current_date - 100 then
    raise exception 'Período inválido.' using errcode = '22023';
  end if;
  return json_build_object(
    'agora', now(),
    'empresas', coalesce((
      select json_agg(json_build_object('id', e.id, 'nome', e.nome, 'versao', e.versao, 'partes', (
        select json_object_agg(p.chave, p.dados) from public.ponto_partes p
        where p.empresa = e.id and p.dados is not null and (p.chave = 'cadastro'
          or (p.chave like 'dia:%' and substr(p.chave, 5) >= to_char(p_de, 'YYYY-MM-DD'))
          or (p.chave like 'fechado:%' and substr(p.chave, 9) >= to_char(p_de, 'YYYY-MM'))))) order by e.criada_em, e.id)
      from public.ponto_empresas e
      where e.removida_em is null and (v_servico or public.ponto_nivel(e.id) is not null)), '[]'::json),
    'batidas', coalesce((
      select json_agg(json_build_object('id', b.id, 'tecnico_id', b.tecnico_id,
        'data', to_char(b.em at time zone 'America/Fortaleza', 'YYYY-MM-DD'),
        'hora', to_char(b.em at time zone 'America/Fortaleza', 'HH24:MI:SS'), 'offline', b.offline) order by b.em)
      from public.ponto_batidas_fora(p_de) b
      where v_servico or b.tecnico_id in (select t.id from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id))), '[]'::json));
end;
$$;

-- [2] ponto × OS --------------------------------------------------------------------------------
-- Horários das OS e do rastro de GPS por técnico e dia. Sem dado de cliente: só o número da OS.
create or replace function public.ponto_os_periodo(p_de date, p_ate date)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_ini timestamptz := p_de::timestamp at time zone 'America/Fortaleza';
  v_fim timestamptz := (p_ate + 1)::timestamp at time zone 'America/Fortaleza';
begin
  if not public.ponto_permitido('ver') then
    raise exception 'Sem acesso ao ponto.' using errcode = '42501';
  end if;
  if p_de is null or p_ate is null or p_de > p_ate or p_ate - p_de > 62 then
    raise exception 'Escolha um período de até 2 meses.' using errcode = '22023';
  end if;
  return json_build_object(
    'os', coalesce((
      select json_agg(json_build_object('id', o.id, 'numero', coalesce(o.numero::text, o.id::text), 'tecnico_id', o.tecnico_id, 'status', o.status,
        'ini', to_char(o.executando_em at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI'),
        'fim', to_char(o.finalizado_em at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI')) order by coalesce(o.executando_em, o.finalizado_em))
      from public.campo_os o
      where o.tecnico_id in (select t.id from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id))
        and ((o.executando_em >= v_ini and o.executando_em < v_fim) or (o.finalizado_em >= v_ini and o.finalizado_em < v_fim))), '[]'::json),
    'gps', coalesce((
      select json_agg(json_build_object('tecnico_id', g.tecnico_id, 'data', g.dia, 'ini', g.ini, 'fim', g.fim, 'n', g.n))
      from (select j.tecnico_id, to_char(j.em at time zone 'America/Fortaleza', 'YYYY-MM-DD') as dia,
          to_char(min(j.em) at time zone 'America/Fortaleza', 'HH24:MI') as ini, to_char(max(j.em) at time zone 'America/Fortaleza', 'HH24:MI') as fim, count(*) as n
        from public.campo_os_trajeto j
        where j.em >= v_ini and j.em < v_fim and j.tecnico_id in (select t.id from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id))
        group by 1, 2) g), '[]'::json));
end;
$$;

-- [3] "Meu ponto" no moviTec --------------------------------------------------------------------
-- Conferência do mês fechado pelo próprio funcionário: ciente (com traço opcional) ou contestação.
create table if not exists public.ponto_conferencias (
  id bigint generated always as identity primary key,
  empresa text not null references public.ponto_empresas (id),
  pessoa text not null,
  mes text not null check (mes ~ '^[0-9]{4}-[0-9]{2}$'),
  fechado_em text not null,
  tecnico_id bigint not null,
  user_id uuid not null,
  tipo text not null check (tipo in ('ciente', 'contestou')),
  texto text check (char_length(texto) <= 1000),
  assinatura text check (char_length(assinatura) <= 80000),
  resumo jsonb not null,
  aparelho text,
  em timestamptz not null default now()
);
comment on column public.ponto_conferencias.fechado_em is 'momento do fechamento conferido: se o mês for reaberto e fechado de novo, a conferência antiga deixa de valer';
create index if not exists ponto_conferencias_mes on public.ponto_conferencias (empresa, mes, pessoa, id desc);
alter table public.ponto_conferencias enable row level security;

-- Tudo o que o técnico precisa para calcular o próprio espelho e o banco de horas, e nada de ninguém mais.
create or replace function public.ponto_meu_ponto()
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  v_tec bigint := public.ponto_tecnico_id();
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec têm ponto por aqui.' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object(
      'empresa', v.empresa, 'nome', v.empresa_nome, 'versao', e.versao,
      'pessoa', (select jsonb_build_object('id', x ->> 'id', 'name', x ->> 'name', 'code', x ->> 'code', 'role', x ->> 'role', 'start', x ->> 'start', 'end', coalesce(x ->> 'end', ''),
          'scale', x ->> 'scale', 'holidays', coalesce(x -> 'holidays', 'true'::jsonb), 'provisional', coalesce(x -> 'provisional', 'false'::jsonb))
        from jsonb_array_elements(c.d -> 'people') x where x ->> 'id' = v.pessoa limit 1),
      'shifts', c.d -> 'shifts', 'scales', c.d -> 'scales', 'settings', c.d -> 'settings', 'holidays', c.d -> 'holidays', 'nacionais', c.d -> 'nacionais',
      'leaves', coalesce((select jsonb_agg(x) from jsonb_array_elements(c.d -> 'leaves') x where x ->> 'person' = v.pessoa), '[]'::jsonb),
      'movements', coalesce((select jsonb_agg(x) from jsonb_array_elements(c.d -> 'movements') x where x ->> 'person' = v.pessoa), '[]'::jsonb),
      'entries', coalesce((select json_object_agg(v.pessoa || '_' || substr(p.chave, 5), p.dados -> v.pessoa) from public.ponto_partes p
        where p.empresa = v.empresa and p.chave like 'dia:%' and p.dados -> v.pessoa is not null), '{}'::json),
      -- batidas que já estão no ponto, dos dias que o moviTec mostra: as outras ainda estão a caminho
      'mt', coalesce((select json_agg(o ->> 'mt')
        from public.ponto_partes p, json_array_elements(case when json_typeof(p.dados) = 'array' then p.dados end) o
        where p.empresa = v.empresa and p.chave like 'orig:%' and substr(p.chave, 6) >= to_char(current_date - 65, 'YYYY-MM-DD')
          and o ->> 'person' = v.pessoa and o ->> 'mt' is not null), '[]'::json),
      'closed', coalesce((select json_object_agg(substr(p.chave, 9), json_build_object('at', p.dados ->> 'at', 'settings', p.dados -> 'settings',
          'nacionais', p.dados -> 'nacionais', 'shifts', p.dados -> 'shifts', 'scales', p.dados -> 'scales',
          'people', coalesce((select json_agg(x) from json_array_elements(p.dados -> 'people') x where x ->> 'id' = v.pessoa), '[]'::json)))
        from public.ponto_partes p where p.empresa = v.empresa and p.chave like 'fechado:%' and p.dados is not null), '{}'::json),
      'conferencias', coalesce((select json_agg(json_build_object('mes', f.mes, 'fechado_em', f.fechado_em, 'tipo', f.tipo, 'texto', f.texto, 'em', f.em) order by f.id)
        from public.ponto_conferencias f where f.empresa = v.empresa and f.pessoa = v.pessoa), '[]'::json)))
    from public.ponto_vinculo_tecnico(v_tec) v
    join public.ponto_empresas e on e.id = v.empresa
    join lateral (select p.dados::jsonb as d from public.ponto_partes p where p.empresa = v.empresa and p.chave = 'cadastro') c on true
  ), '[]'::json);
end;
$$;

create or replace function public.ponto_conferir_mes(p_empresa text, p_mes text, p_fechado_em text, p_tipo text, p_resumo jsonb,
  p_texto text default null, p_assinatura text default null, p_aparelho text default null)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tec bigint := public.ponto_tecnico_id();
  v_pessoa text;
  v_at text;
  v_em timestamptz;
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec têm ponto por aqui.' using errcode = '42501';
  end if;
  select v.pessoa into v_pessoa from public.ponto_vinculo_tecnico(v_tec) v where v.empresa = p_empresa;
  if v_pessoa is null then
    raise exception 'Seu cadastro não está ligado a esta empresa.' using errcode = '42501';
  end if;
  select p.dados ->> 'at' into v_at from public.ponto_partes p
  where p.empresa = p_empresa and p.chave = 'fechado:' || p_mes and p.dados is not null;
  if v_at is null then
    raise exception 'Este mês ainda não foi fechado.' using errcode = '22023';
  end if;
  if v_at is distinct from p_fechado_em then
    raise exception 'O escritório refez o fechamento deste mês. Abra de novo e confira.' using errcode = '22023';
  end if;
  if p_tipo = 'contestou' and char_length(btrim(coalesce(p_texto, ''))) < 3 then
    raise exception 'Conte o que não confere.' using errcode = '22023';
  end if;
  if p_assinatura is not null and p_assinatura !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' then
    raise exception 'Assinatura inválida.' using errcode = '22023';
  end if;
  if (select count(*) from public.ponto_conferencias f where f.empresa = p_empresa and f.pessoa = v_pessoa and f.mes = p_mes and f.fechado_em = v_at) >= 10 then
    raise exception 'Limite de respostas para este mês. Fale com o escritório.' using errcode = '54000';
  end if;
  insert into public.ponto_conferencias (empresa, pessoa, mes, fechado_em, tecnico_id, user_id, tipo, texto, assinatura, resumo, aparelho)
  values (p_empresa, v_pessoa, p_mes, v_at, v_tec, (select auth.uid()), p_tipo, nullif(btrim(coalesce(p_texto, '')), ''), p_assinatura, coalesce(p_resumo, '{}'::jsonb), left(p_aparelho, 300))
  returning em into v_em;
  return json_build_object('ok', true, 'em', v_em);
end;
$$;

-- Para a tela Fechamento: a última resposta de cada pessoa no mês e se ela vale para o fechamento atual.
create or replace function public.ponto_conferencias_mes(p_empresa text, p_mes text)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.ponto_nivel(p_empresa) is null then
    raise exception 'Sem acesso a esta empresa.' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object('pessoa', u.pessoa, 'tipo', u.tipo, 'texto', u.texto, 'em', u.em, 'assinatura', u.assinatura, 'resumo', u.resumo,
      'vale', u.fechado_em is not distinct from (select p.dados ->> 'at' from public.ponto_partes p
        where p.empresa = p_empresa and p.chave = 'fechado:' || p_mes)))
    from (select distinct on (f.pessoa) f.* from public.ponto_conferencias f
      where f.empresa = p_empresa and f.mes = p_mes order by f.pessoa, f.id desc) u), '[]'::json);
end;
$$;

-- [4] avisos e financeiro -----------------------------------------------------------------------
create table if not exists public.ponto_config (
  id smallint primary key default 1 check (id = 1),
  dados jsonb not null default '{}'::jsonb check (jsonb_typeof(dados) = 'object'),
  alterado_em timestamptz,
  alterado_por uuid
);
insert into public.ponto_config (id) values (1) on conflict do nothing;
alter table public.ponto_config enable row level security;

create table if not exists public.ponto_avisos (
  id bigint generated always as identity primary key,
  dia date not null,
  tipo text not null check (tipo in ('resumo', 'entrada', 'saida')),
  destino text not null,
  canal text not null default 'whatsapp' check (canal in ('whatsapp', 'celular')),
  status text not null default 'enviando',
  manual boolean not null default false,
  erro text,
  wa_id text,
  criado_em timestamptz not null default now(),
  enviado_em timestamptz,
  unique (dia, tipo, destino)
);
alter table public.ponto_avisos enable row level security;

create or replace function public.ponto_config_ler()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() is not true then
    raise exception 'Acesso restrito à administração.' using errcode = '42501';
  end if;
  return json_build_object('dados', (select g.dados from public.ponto_config g where g.id = 1),
    'avisos', coalesce((select json_agg(a) from (select v.dia, v.tipo, v.canal, v.status, v.erro, v.manual, v.criado_em, v.enviado_em
      from public.ponto_avisos v order by v.id desc limit 12) a), '[]'::json));
end;
$$;

create or replace function public.ponto_config_gravar(p_dados jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb := coalesce(p_dados -> 'resumo', '{}'::jsonb);
  l jsonb := coalesce(p_dados -> 'lembrete', '{}'::jsonb);
begin
  if public.is_admin() is not true then
    raise exception 'Acesso restrito à administração.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_dados) is distinct from 'object' or jsonb_typeof(r) <> 'object' or jsonb_typeof(l) <> 'object' then
    raise exception 'Configuração inválida.' using errcode = '22023';
  end if;
  if coalesce(r ->> 'hora', '08:00') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Hora inválida. Use HH:MM.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(r -> 'destinos', '[]'::jsonb)) <> 'array'
     or exists (select 1 from jsonb_array_elements_text(coalesce(r -> 'destinos', '[]'::jsonb)) t where t !~ '^[0-9]{12,13}$') then
    raise exception 'Confira os números de WhatsApp: use DDD e número.' using errcode = '22023';
  end if;
  if coalesce((r ->> 'ativo')::boolean, false) and jsonb_array_length(coalesce(r -> 'destinos', '[]'::jsonb)) = 0 then
    raise exception 'Informe ao menos um WhatsApp antes de ligar o resumo.' using errcode = '22023';
  end if;
  update public.ponto_config g set alterado_em = now(), alterado_por = (select auth.uid()), dados = jsonb_build_object(
    'resumo', jsonb_build_object('ativo', coalesce((r ->> 'ativo')::boolean, false), 'hora', coalesce(r ->> 'hora', '08:00'),
      'dias', case when jsonb_typeof(r -> 'dias') = 'array' then r -> 'dias' else '[1,2,3,4,5,6]'::jsonb end, 'destinos', coalesce(r -> 'destinos', '[]'::jsonb)),
    'lembrete', jsonb_build_object('ativo', coalesce((l ->> 'ativo')::boolean, false), 'minutos', least(greatest(coalesce((l ->> 'minutos')::integer, 30), 10), 180),
      'whatsapp', coalesce((l ->> 'whatsapp')::boolean, false)))
  where g.id = 1;
end;
$$;

-- Título no Contas a Pagar com o custo das horas do mês fechado. Um por mês: refazer atualiza o que está em aberto.
create table if not exists public.ponto_custos (
  empresa text not null references public.ponto_empresas (id),
  mes text not null,
  lancamento_id bigint not null,
  valor numeric not null,
  nome text,
  em timestamptz not null default now(),
  primary key (empresa, mes, lancamento_id)
);
alter table public.ponto_custos enable row level security;

create or replace function public.ponto_custo_ver(p_empresa text, p_mes text)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.ponto_nivel(p_empresa) is null or not public.ponto_ve_valores() then
    raise exception 'Sem acesso aos valores.' using errcode = '42501';
  end if;
  return json_build_object(
    'pode_lancar', public.ponto_nivel(p_empresa) = 'editar' and public.meu_perfil() in ('admin', 'operador') and coalesce(public.pode_modulo_editar('financeiro'), false),
    'titulo', (select json_build_object('id', l.id, 'valor', c.valor, 'vencimento', l.data, 'plano', l.plano, 'por', c.nome, 'em', c.em,
        'situacao', case when l.deletado then 'excluído' when l.cancelado then 'cancelado' when l.estornado then 'estornado' when l.status = 'Pago' then 'pago' else 'em aberto' end)
      from public.ponto_custos c join public.lancamentos l on l.id = c.lancamento_id
      where c.empresa = p_empresa and c.mes = p_mes order by c.em desc limit 1),
    'planos', coalesce((select json_agg(json_build_object('grupo', g ->> 'g', 'contas', (
        select json_agg((i ->> 'c') || ' ' || (i ->> 'n')) from jsonb_array_elements(g -> 'itens') i where (i ->> 'l')::integer >= 1)))
      from (select p.dados from public.plano p order by p.id limit 1) z, jsonb_array_elements(z.dados) g where g ->> 't' <> 'rec'), '[]'::json));
end;
$$;

create or replace function public.ponto_custo_lancar(p_empresa text, p_mes text, p_valor numeric, p_vencimento date, p_plano text, p_historico text)
returns json language plpgsql volatile security definer set search_path = '' as $$
declare
  v_valor numeric := round(p_valor, 2);
  v_nome text;
  v_email text;
  v_id bigint;
  v_novo boolean := false;
begin
  if public.ponto_nivel(p_empresa) is distinct from 'editar' or not public.ponto_ve_valores()
     or public.meu_perfil() not in ('admin', 'operador') or not coalesce(public.pode_modulo_editar('financeiro'), false) then
    raise exception 'Seu usuário não pode lançar no Contas a Pagar.' using errcode = '42501';
  end if;
  if v_valor is null or v_valor <= 0 or p_vencimento is null or btrim(coalesce(p_plano, '')) = '' then
    raise exception 'Informe valor, vencimento e plano de contas.' using errcode = '22023';
  end if;
  perform 1 from public.ponto_empresas e where e.id = p_empresa for update;
  if not exists (select 1 from public.ponto_partes p where p.empresa = p_empresa and p.chave = 'fechado:' || p_mes and p.dados is not null) then
    raise exception 'Feche o mês antes de lançar o custo.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(p.nome), ''), p.email, 'Usuário'), p.email into v_nome, v_email from public.perfis p where p.id = (select auth.uid());
  select l.id into v_id from public.ponto_custos c join public.lancamentos l on l.id = c.lancamento_id
  where c.empresa = p_empresa and c.mes = p_mes and not l.deletado and not l.cancelado and not l.estornado
  order by c.em desc limit 1 for update of l;
  if v_id is not null and not exists (select 1 from public.lancamentos l where l.id = v_id and l.status = 'A Pagar' and not coalesce(l.parcial, false)) then
    raise exception 'O título deste mês já foi pago. Ajuste a diferença direto no Contas a Pagar.' using errcode = '22023';
  end if;
  if v_id is null then
    v_novo := true;
    insert into public.lancamentos (tipo, data, data_original, status, plano, fornecedor, a_receber, recebido, a_pagar, pago, valor_liquido, historico, lin)
    values ('pagar', p_vencimento, p_vencimento, 'A Pagar', left(btrim(p_plano), 200), 'Folha de pagamento', 0, 0, v_valor, 0, 0,
      left(btrim(coalesce(p_historico, '')), 500), (select coalesce(max(x.lin), 0) + 1 from public.lancamentos x))
    returning id into v_id;
  else
    update public.lancamentos l set data = p_vencimento, plano = left(btrim(p_plano), 200), a_pagar = v_valor, historico = left(btrim(coalesce(p_historico, '')), 500)
    where l.id = v_id;
  end if;
  insert into public.ponto_custos (empresa, mes, lancamento_id, valor, nome) values (p_empresa, p_mes, v_id, v_valor, v_nome)
  on conflict (empresa, mes, lancamento_id) do update set valor = excluded.valor, nome = excluded.nome, em = now();
  insert into public.auditoria (usuario_id, usuario_nome, usuario_email, acao, modulo, registro_tabela, registro_id, detalhe)
  values ((select auth.uid()), v_nome, v_email, case when v_novo then 'criacao' else 'alteracao' end, 'Contas a Pagar', 'lancamentos', v_id::text,
    left(btrim(coalesce(p_historico, '')), 300) || ' (lançado pelo NexoPonto)');
  return json_build_object('ok', true, 'id', v_id, 'novo', v_novo);
end;
$$;

-- [5] sem acesso anônimo ------------------------------------------------------------------------
-- As funções do ponto já recusam quem não está logado; aqui o acesso anônimo nem chega nelas.
revoke execute on function
  public.ponto_abrir(jsonb), public.ponto_versoes_atuais(), public.ponto_gravar(json, text), public.ponto_historico(text, bigint, integer),
  public.ponto_versao(text, bigint), public.ponto_restaurar(text, bigint, bigint), public.ponto_acessos_lista(), public.ponto_acessos_definir(uuid, jsonb),
  public.ponto_nivel(text), public.ponto_ve_valores(), public.ponto_vinculo_tecnico(bigint), public.ponto_ve_tecnico(bigint), public.ponto_vinculos(),
  public.ponto_equipe(), public.ponto_recente(date), public.ponto_os_periodo(date, date), public.ponto_meu_ponto(),
  public.ponto_conferir_mes(text, text, text, text, jsonb, text, text, text), public.ponto_conferencias_mes(text, text),
  public.ponto_config_ler(), public.ponto_config_gravar(jsonb), public.ponto_custo_ver(text, text),
  public.ponto_custo_lancar(text, text, numeric, date, text, text)
from public, anon;
grant execute on function
  public.ponto_abrir(jsonb), public.ponto_versoes_atuais(), public.ponto_gravar(json, text), public.ponto_historico(text, bigint, integer),
  public.ponto_versao(text, bigint), public.ponto_restaurar(text, bigint, bigint), public.ponto_acessos_lista(), public.ponto_acessos_definir(uuid, jsonb),
  public.ponto_nivel(text), public.ponto_ve_valores(), public.ponto_vinculo_tecnico(bigint), public.ponto_ve_tecnico(bigint), public.ponto_vinculos(),
  public.ponto_equipe(), public.ponto_recente(date), public.ponto_os_periodo(date, date), public.ponto_meu_ponto(),
  public.ponto_conferir_mes(text, text, text, text, jsonb, text, text, text), public.ponto_conferencias_mes(text, text),
  public.ponto_config_ler(), public.ponto_config_gravar(jsonb), public.ponto_custo_ver(text, text),
  public.ponto_custo_lancar(text, text, numeric, date, text, text)
to authenticated, service_role;

-- [6] quem tem empresas escolhidas só vê as batidas e as selfies dos técnicos delas ---------------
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
        'offline', b.offline, 'hora_origem', b.hora_origem, 'relogio_dif_s', b.relogio_dif_s, 'recebido_em', b.recebido_em
      ) order by b.em)
      from public.ponto_batidas b
      where b.em >= (p_de::timestamp at time zone 'America/Fortaleza')
        and b.em < ((p_ate + 1)::timestamp at time zone 'America/Fortaleza')
        and b.tecnico_id in (select t.id from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id))
    ), '[]'::jsonb),
    'tecnicos', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'nome', t.nome,
        'ativo', coalesce(t.status, 'ativo') <> 'inativo') order by t.nome)
      from public.campo_tecnicos t where public.ponto_ve_tecnico(t.id)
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
  where b.id = any(p_ids) and public.ponto_ve_tecnico(b.tecnico_id)
  order by b.em;
end;
$$;

-- O case evita converter em número o caminho de arquivos de outras pastas do Storage.
alter policy ponto_selfie_ver on storage.objects using (
  case when bucket_id = 'ponto-selfies' and split_part(name, '/', 1) ~ '^[0-9]{1,18}$'
    then split_part(name, '/', 1) = (select public.ponto_tecnico_id())::text
      or public.ponto_ve_tecnico(split_part(name, '/', 1)::bigint)
    else false end);

-- [7] quando avisar -------------------------------------------------------------------------------
-- O pulso (pg_cron, de 5 em 5 minutos) decide aqui, no banco, se há algo para fazer agora. Só então chama
-- a API, que monta o texto e envia. Com tudo desligado e nenhuma batida por entrar, nenhuma chamada sai daqui.
alter table public.ponto_config add column if not exists resumo_dia date;
alter table public.ponto_config add column if not exists chamado_em timestamptz;
alter table public.ponto_config add column if not exists entrada_em timestamptz;
comment on column public.ponto_config.resumo_dia is 'Último dia em que a API terminou o resumo (ou viu que não havia o que mandar).';
comment on column public.ponto_config.entrada_em is 'Até quando a API já olhou as batidas do moviTec que faltavam entrar no ponto ([8]).';

create or replace function public.ponto_pulso_tarefas(p_agora timestamp default (now() at time zone 'America/Fortaleza'))
returns text[] language plpgsql stable security definer set search_path = '' as $$
declare
  g public.ponto_config;
  v_dia date := p_agora::date;
  v_minuto integer := extract(hour from p_agora)::integer * 60 + extract(minute from p_agora)::integer;
  v_resumo integer;
  v_espera integer;
  v_tarefas text[] := '{}';
begin
  select * into g from public.ponto_config where id = 1;
  if not found then return v_tarefas; end if;

  -- batida que ainda não entrou no ponto: a chamada da hora falhou, ou algo mudou e agora ela pode caber.
  -- A que ficou de fora por mês fechado ou falta de vínculo não é tentada de novo enquanto nada mudar.
  if exists (select 1 from public.ponto_batidas_fora(v_dia - 93) f
    where g.entrada_em is null or f.recebido_em > g.entrada_em - interval '2 minutes'
      or exists (select 1 from public.ponto_empresas e where e.alterado_em > g.entrada_em)) then
    v_tarefas := v_tarefas || 'batidas'::text;
  end if;

  -- resumo: uma vez por dia, da hora marcada até 4 horas depois
  if (g.dados #>> '{resumo,ativo}')::boolean is true and g.resumo_dia is distinct from v_dia
     and coalesce(g.dados #> '{resumo,dias}', '[]'::jsonb) @> to_jsonb(extract(dow from p_agora)::integer) then
    v_resumo := extract(epoch from coalesce(g.dados #>> '{resumo,hora}', '08:00')::time)::integer / 60;
    if v_minuto >= v_resumo and v_minuto < v_resumo + 240 then
      v_tarefas := v_tarefas || 'resumo'::text;
    end if;
  end if;

  -- lembrete: só nos 15 minutos depois de alguma entrada ou saída prevista (mais a espera escolhida)
  if (g.dados #>> '{lembrete,ativo}')::boolean is true then
    v_espera := coalesce((g.dados #>> '{lembrete,minutos}')::integer, 30);
    if exists (
      select 1
      from public.ponto_empresas e
      join public.ponto_partes p on p.empresa = e.id and p.chave = 'cadastro' and p.dados is not null
      cross join lateral json_array_elements(p.dados -> 'shifts') s
      cross join lateral (values (s -> 'times' ->> 0), (s -> 'times' ->> -1)) h (hora)
      where e.removida_em is null and p.dados::jsonb -> 'movitecLinks' is not null and h.hora ~ '^[0-2][0-9]:[0-5][0-9]$'
        and (v_minuto - v_espera - split_part(h.hora, ':', 1)::integer * 60 - split_part(h.hora, ':', 2)::integer + 2880) % 1440 < 15
    ) then
      v_tarefas := v_tarefas || 'lembrete'::text;
    end if;
  end if;
  return v_tarefas;
end;
$$;

create or replace function public.ponto_pulso()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tarefas text[] := public.ponto_pulso_tarefas();
begin
  if cardinality(v_tarefas) = 0 then return; end if;
  if public.ponto_chamar(v_tarefas) then
    update public.ponto_config set chamado_em = now() where id = 1;
  end if;
end;
$$;
revoke execute on function public.ponto_pulso_tarefas(timestamp), public.ponto_pulso() from public, anon, authenticated;
grant execute on function public.ponto_pulso_tarefas(timestamp), public.ponto_pulso() to service_role;

select cron.schedule('ponto-avisos', '*/5 * * * *', 'select public.ponto_pulso();');

-- [8] a batida do moviTec vai direto para o ponto ---------------------------------------------------
-- O técnico bate, o gatilho chama a API e ela põe a batida no dia dele (tarefa "batidas" de api/_ponto.js), em
-- segundos e sem ninguém clicar. A regra do que entra é a mesma da tela (ponto-nucleo.js), por isso não fica
-- aqui. Se a chamada falhar, o pulso de [7] tenta de novo em até 5 minutos.

-- As batidas que ainda não estão no ponto de nenhuma empresa. Sem security definer de propósito: só funciona
-- dentro das funções do ponto, porque direto pela API ninguém lê as tabelas.
create or replace function public.ponto_batidas_fora(p_de date)
returns setof public.ponto_batidas language sql stable set search_path = '' as $$
  with dentro as (
    select o ->> 'mt' as mt
    from public.ponto_partes p
    join public.ponto_empresas e on e.id = p.empresa and e.removida_em is null
    cross join lateral json_array_elements(case when json_typeof(p.dados) = 'array' then p.dados end) o
    where p.chave like 'orig:%' and substr(p.chave, 6) >= to_char(p_de - 1, 'YYYY-MM-DD') and o ->> 'mt' is not null)
  select b.* from public.ponto_batidas b
  where b.em >= p_de::timestamp at time zone 'America/Fortaleza'
    and not exists (select 1 from dentro d where d.mt = b.id::text);
$$;

-- O que a API lê para pôr as batidas no ponto: as que faltam, dos últimos 3 meses, e de cada empresa só o
-- cadastro e os dias em volta delas (a saída de madrugada é do dia anterior).
create or replace function public.ponto_entrada()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Só o MoviOne usa esta função.' using errcode = '42501';
  end if;
  return (
    with fora as materialized (
      select b.*, b.em at time zone 'America/Fortaleza' as aqui
      from public.ponto_batidas_fora((now() at time zone 'America/Fortaleza')::date - 93) b),
    dias as (select distinct to_char(f.aqui - make_interval(days => n), 'YYYY-MM-DD') as d from fora f, generate_series(0, 1) n),
    chaves as (
      select 'dia:' || d as chave from dias union select 'orig:' || d from dias
      union select 'fechado:' || left(d, 7) from dias union select 'cadastro' from dias)
    select json_build_object('agora', now(),
      'batidas', coalesce((
        select json_agg(json_build_object('id', f.id, 'tecnico_id', f.tecnico_id, 'data', to_char(f.aqui, 'YYYY-MM-DD'),
          'hora', to_char(f.aqui, 'HH24:MI:SS'), 'offline', f.offline) order by f.em) from fora f), '[]'::json),
      'empresas', coalesce((
        select json_agg(json_build_object('id', e.id, 'nome', e.nome, 'versao', e.versao, 'partes', x.partes) order by e.criada_em, e.id)
        from public.ponto_empresas e
        join lateral (select json_object_agg(p.chave, p.dados) as partes from public.ponto_partes p
          where p.empresa = e.id and p.dados is not null and p.chave in (select k.chave from chaves k)) x on x.partes is not null
        where e.removida_em is null), '[]'::json)));
end;
$$;

-- Chama a API do ponto. O pedido só sai quando a gravação termina. Sem security definer, pelo mesmo motivo.
create or replace function public.ponto_chamar(p_tarefas text[])
returns boolean language plpgsql volatile set search_path = '' as $$
declare
  v_token text;
begin
  -- mesmo token do pulso das campanhas do MoviTalk
  select m.token into v_token from public.atend_whatsapp_monitor m where m.id = 1;
  if v_token is null or length(v_token) < 32 then return false; end if;
  perform net.http_post(
    url := 'https://movicontrol.vercel.app/api/atendimento',
    body := jsonb_build_object('acao', 'ponto.rodar', 'tarefas', to_jsonb(p_tarefas)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-monitor-token', v_token),
    timeout_milliseconds := 55000
  );
  return true;
end;
$$;

-- Dois momentos: a batida chegou, ou o escritório salvou algo que pode destravar uma batida parada (vínculo,
-- início da contagem, mês reaberto, volta a uma versão antiga). Uma falha aqui nunca impede a batida nem a gravação.
create or replace function public.ponto_batidas_entrar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'ponto_batidas'
     or exists (select 1 from public.ponto_batidas_fora((now() at time zone 'America/Fortaleza')::date - 93)) then
    perform public.ponto_chamar(array['batidas']);
  end if;
  return null;
exception when others then
  raise warning 'NexoPonto: a batida está guardada e entra no próximo pulso: %', sqlerrm;
  return null;
end;
$$;
create or replace trigger ponto_batida_entrar after insert on public.ponto_batidas
  for each row execute function public.ponto_batidas_entrar();
do $$
begin
  -- adiado para o fim da gravação, quando as partes da empresa já mudaram. Quem grava sem login é a própria API.
  if not exists (select 1 from pg_trigger t where t.tgname = 'ponto_empresa_destravar' and t.tgrelid = 'public.ponto_empresas'::regclass) then
    create constraint trigger ponto_empresa_destravar after insert or update of versao on public.ponto_empresas
      deferrable initially deferred for each row when (new.alterado_por is not null)
      execute function public.ponto_batidas_entrar();
  end if;
end;
$$;
revoke execute on function public.ponto_batidas_fora(date), public.ponto_entrada(), public.ponto_chamar(text[]), public.ponto_batidas_entrar()
from public, anon, authenticated;
grant execute on function public.ponto_batidas_fora(date), public.ponto_entrada(), public.ponto_chamar(text[]) to service_role;
