-- Veículos v2: o que as etapas 2 a 5 das melhorias da frota precisam no banco.
-- Depende de infra/frota.sql, infra/frota-detalhes.sql e infra/frota-previsoes.sql (etapa 1).
-- Só acrescenta: colunas, tabelas, funções, gatilhos, regras e permissões. Nada é apagado
-- nem retirado, e o script pode ser aplicado de novo sem efeito.
--   Etapa 2: abastecimento pelo moviTec (funções frota_campo_*) e fotos do comprovante (anexos)
--   Etapa 3: vencimentos de documentos (frota_vencimentos), pendências para o menu e o aviso diário
--   Etapa 4: vínculo com o Contas a Pagar (financeiro_id) e registro de quem lançou/alterou/excluiu
--   Etapa 5: ficha do veículo, plano de manutenção (frota_planos) e multas com condutor
begin;

-- =====================================================================
-- Lançamentos: autoria, origem, comprovantes, financeiro, condutor e multa
-- =====================================================================
alter table public.frota_lancamentos
  add column if not exists criado_por uuid,
  add column if not exists criado_por_nome varchar(200),
  add column if not exists atualizado_por uuid,
  add column if not exists atualizado_por_nome varchar(200),
  -- quem lançou: o escritório (movione) ou o técnico na rua (movitec)
  add column if not exists origem varchar(20) not null default 'movione',
  -- o moviTec não recusa um odômetro estranho (o técnico está no posto): grava e pede conferência
  add column if not exists conferir_motivo varchar(300),
  -- fotos do cupom/nota: [{chave, nome, tipo, tamanho, enviado_em}] no R2 (prefixo frota/)
  add column if not exists anexos jsonb not null default '[]'::jsonb,
  -- título gerado no Contas a Pagar (tabela lancamentos do financeiro)
  add column if not exists financeiro_id bigint references public.lancamentos(id) on delete set null,
  add column if not exists condutor varchar(200),
  add column if not exists tecnico_id bigint references public.campo_tecnicos(id) on delete set null,
  add column if not exists multa_auto varchar(60),
  add column if not exists multa_pontos smallint,
  add column if not exists multa_vencimento date,
  add column if not exists multa_situacao varchar(20);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frota_origem_valida' and conrelid = 'public.frota_lancamentos'::regclass) then
    alter table public.frota_lancamentos add constraint frota_origem_valida check (origem in ('movione', 'movitec'));
  end if;
end;
$$;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frota_anexos_lista' and conrelid = 'public.frota_lancamentos'::regclass) then
    alter table public.frota_lancamentos add constraint frota_anexos_lista
      check (jsonb_typeof(anexos) = 'array' and jsonb_array_length(anexos) <= 10);
  end if;
end;
$$;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frota_multa_dados' and conrelid = 'public.frota_lancamentos'::regclass) then
    alter table public.frota_lancamentos add constraint frota_multa_dados check (
  (tipo = 'despesa' or (multa_auto is null and multa_pontos is null and multa_vencimento is null and multa_situacao is null))
  and (multa_pontos is null or multa_pontos between 0 and 99)
  and (multa_situacao is null or multa_situacao in ('a_pagar', 'paga', 'recurso', 'indicado'))
  and (multa_vencimento is null or isfinite(multa_vencimento))
);
  end if;
end;
$$;

create unique index if not exists frota_lancamentos_financeiro_uidx
  on public.frota_lancamentos (financeiro_id) where financeiro_id is not null;
create index if not exists frota_lancamentos_conferir_idx
  on public.frota_lancamentos (criado_em desc) where conferir_motivo is not null;
create index if not exists frota_lancamentos_tecnico_idx
  on public.frota_lancamentos (tecnico_id, criado_em desc) where tecnico_id is not null;

-- =====================================================================
-- Veículos: ficha completa
-- =====================================================================
alter table public.frota_veiculos
  add column if not exists tipo varchar(20),
  add column if not exists combustivel_padrao varchar(200),
  add column if not exists tanque_litros numeric(7,2),
  add column if not exists renavam varchar(20),
  add column if not exists chassi varchar(30),
  add column if not exists cor varchar(60),
  -- técnico que costuma usar o veículo: aparece primeiro no moviTec dele
  add column if not exists tecnico_id bigint references public.campo_tecnicos(id) on delete set null,
  add column if not exists criado_por uuid,
  add column if not exists criado_por_nome varchar(200),
  add column if not exists atualizado_por uuid,
  add column if not exists atualizado_por_nome varchar(200);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'frota_veiculo_ficha' and conrelid = 'public.frota_veiculos'::regclass) then
    alter table public.frota_veiculos add constraint frota_veiculo_ficha check (
  (tipo is null or tipo in ('carro', 'utilitario', 'moto', 'caminhao', 'outro'))
  and (tanque_litros is null or (tanque_litros > 0 and tanque_litros <= 2000))
);
  end if;
end;
$$;

-- =====================================================================
-- Vencimentos de documentos (IPVA, licenciamento, seguro, CNH...)
-- =====================================================================
create table if not exists public.frota_vencimentos (
  id uuid primary key default gen_random_uuid(),
  veiculo_id uuid references public.frota_veiculos(id) on delete cascade,
  tipo varchar(20) not null check (tipo in ('ipva', 'licenciamento', 'seguro', 'cnh', 'vistoria', 'tacografo', 'outro')),
  descricao varchar(200),
  condutor varchar(200),
  tecnico_id bigint references public.campo_tecnicos(id) on delete set null,
  vencimento date not null check (isfinite(vencimento)),
  valor numeric(14,2) check (valor between 0 and 999999999999.99),
  antecedencia_dias smallint not null default 30 check (antecedencia_dias between 0 and 365),
  concluido_em date check (isfinite(concluido_em)),
  lancamento_id uuid references public.frota_lancamentos(id) on delete set null,
  observacoes varchar(2000),
  anexos jsonb not null default '[]'::jsonb check (jsonb_typeof(anexos) = 'array' and jsonb_array_length(anexos) <= 10),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  criado_por uuid,
  criado_por_nome varchar(200),
  atualizado_por uuid,
  atualizado_por_nome varchar(200),
  -- CNH é da pessoa; os demais documentos são do veículo
  constraint frota_vencimento_alvo check (
    case when tipo = 'cnh' then nullif(btrim(condutor), '') is not null or tecnico_id is not null
    else veiculo_id is not null end
  ),
  constraint frota_vencimento_outro check (tipo <> 'outro' or nullif(btrim(descricao), '') is not null)
);
create index if not exists frota_vencimentos_abertos_idx
  on public.frota_vencimentos (vencimento) where concluido_em is null;
create index if not exists frota_vencimentos_veiculo_idx on public.frota_vencimentos (veiculo_id);

-- =====================================================================
-- Plano de manutenção por veículo
-- =====================================================================
create table if not exists public.frota_planos (
  id uuid primary key default gen_random_uuid(),
  veiculo_id uuid not null references public.frota_veiculos(id) on delete cascade,
  servico varchar(200) not null check (btrim(servico) <> ''),
  categoria varchar(200),
  intervalo_km integer check (intervalo_km between 1 and 1000000),
  intervalo_dias integer check (intervalo_dias between 1 and 3650),
  ativo boolean not null default true,
  observacoes varchar(2000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  criado_por uuid,
  criado_por_nome varchar(200),
  atualizado_por uuid,
  atualizado_por_nome varchar(200),
  constraint frota_plano_intervalo check (intervalo_km is not null or intervalo_dias is not null)
);
create unique index if not exists frota_planos_servico_uidx
  on public.frota_planos (veiculo_id, lower(btrim(servico)));

-- =====================================================================
-- Carimbos e autoria (quem lançou e quem alterou por último)
-- =====================================================================
create or replace function public.frota_preparar_registro()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_nome varchar(200);
begin
  if v_uid is not null then
    select left(coalesce(
      (select nullif(btrim(p.nome), '') from public.perfis p where p.id = v_uid),
      (select nullif(btrim(t.nome), '') from public.campo_tecnicos t where t.user_id = v_uid order by t.id limit 1),
      (select nullif(btrim(p.email), '') from public.perfis p where p.id = v_uid)), 200) into v_nome;
  end if;
  if tg_table_name = 'frota_veiculos' then
    new.placa := upper(regexp_replace(new.placa, '[-[:space:]]', '', 'g'));
  end if;
  if tg_op = 'INSERT' then
    new.criado_em := clock_timestamp();
    new.atualizado_em := new.criado_em;
    new.criado_por := v_uid;
    new.criado_por_nome := v_nome;
  else
    if new.id is distinct from old.id then
      raise exception 'O identificador do registro de frota não pode ser alterado.';
    end if;
    new.criado_em := old.criado_em;
    new.criado_por := old.criado_por;
    new.criado_por_nome := old.criado_por_nome;
    new.atualizado_em := greatest(clock_timestamp(), old.atualizado_em + interval '1 microsecond');
  end if;
  new.atualizado_por := v_uid;
  new.atualizado_por_nome := v_nome;
  return new;
end;
$$;

create or replace trigger frota_preparar_veiculo before insert or update on public.frota_veiculos
  for each row execute function public.frota_preparar_registro();
create or replace trigger frota_preparar_lancamento before insert or update on public.frota_lancamentos
  for each row execute function public.frota_preparar_registro();
create or replace trigger frota_preparar_vencimento before insert or update on public.frota_vencimentos
  for each row execute function public.frota_preparar_registro();
create or replace trigger frota_preparar_plano before insert or update on public.frota_planos
  for each row execute function public.frota_preparar_registro();

-- =====================================================================
-- Auditoria: toda criação, alteração e exclusão da frota vai para public.auditoria
-- (o mesmo registro do resto do MoviOne), com quem fez e o que mudou.
-- =====================================================================
create or replace function public.frota_auditar()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_reg jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_campos text;
  v_placa text;
  v_resumo text;
  v_email text;
  v_nome text;
begin
  if tg_op = 'UPDATE' then
    select string_agg(k, ', ' order by k) into v_campos
    from jsonb_object_keys(v_reg) k
    where k not in ('atualizado_em', 'atualizado_por', 'atualizado_por_nome')
      and (v_reg -> k) is distinct from (to_jsonb(old) -> k);
    if v_campos is null then return null; end if;
  end if;

  v_placa := case when tg_table_name = 'frota_veiculos' then v_reg ->> 'placa'
    else (select v.placa from public.frota_veiculos v where v.id = (v_reg ->> 'veiculo_id')::uuid) end;

  v_resumo := case tg_table_name
    when 'frota_veiculos' then concat_ws(' · ', v_placa, v_reg ->> 'modelo')
    when 'frota_lancamentos' then concat_ws(' · ',
      case v_reg ->> 'tipo' when 'abastecimento' then 'Abastecimento' when 'manutencao' then 'Manutenção' else 'Despesa' end,
      v_placa, to_char((v_reg ->> 'data')::date, 'DD/MM/YYYY'), 'R$ ' || replace(v_reg ->> 'valor', '.', ','),
      left(v_reg ->> 'descricao', 120),
      case when v_reg ->> 'origem' = 'movitec' then 'pelo moviTec' end)
    when 'frota_vencimentos' then concat_ws(' · ', 'Vencimento ' || upper(v_reg ->> 'tipo'), coalesce(v_placa, v_reg ->> 'condutor'),
      'vence ' || to_char((v_reg ->> 'vencimento')::date, 'DD/MM/YYYY'),
      case when v_reg ->> 'concluido_em' is not null then 'concluído' end)
    else concat_ws(' · ', 'Plano ' || (v_reg ->> 'servico'), v_placa)
  end;
  if v_campos is not null then v_resumo := v_resumo || ' · mudou: ' || v_campos; end if;

  if v_uid is not null then
    select p.email, nullif(btrim(p.nome), '') into v_email, v_nome from public.perfis p where p.id = v_uid;
    if v_nome is null then
      select nullif(btrim(t.nome), '') into v_nome from public.campo_tecnicos t where t.user_id = v_uid order by t.id limit 1;
    end if;
    v_nome := coalesce(v_nome, v_email);
  end if;

  insert into public.auditoria (usuario_id, usuario_nome, usuario_email, acao, modulo, registro_tabela, registro_id, detalhe)
  values (v_uid, coalesce(v_nome, 'Sistema'), v_email,
    case tg_op when 'INSERT' then 'criacao' when 'UPDATE' then 'alteracao' else 'exclusao' end,
    'Veículos', tg_table_name, v_reg ->> 'id', left(v_resumo, 500));
  return null;
end;
$$;

do $$
declare
  tabela text;
begin
  foreach tabela in array array['frota_veiculos', 'frota_lancamentos', 'frota_vencimentos', 'frota_planos'] loop
    execute format('create or replace trigger frota_auditar after insert or update or delete on public.%I
      for each row execute function public.frota_auditar()', tabela);
  end loop;
end;
$$;

create index if not exists auditoria_modulo_registro_idx
  on public.auditoria (modulo, registro_id, created_at desc);

-- Histórico da frota para quem pode ver a frota (a tabela auditoria só abre para o financeiro).
create or replace function public.frota_historico(p_registro text default null, p_limite integer default 50)
returns table (id bigint, created_at timestamptz, usuario_nome text, acao text, registro_tabela text, registro_id text, detalhe text)
language sql stable security definer set search_path = '' as $$
  select a.id, a.created_at, a.usuario_nome, a.acao, a.registro_tabela, a.registro_id, a.detalhe
  from public.auditoria a
  where public.frota_permitido('ver') and a.modulo = 'Veículos'
    and (p_registro is null or a.registro_id = p_registro)
  order by a.created_at desc, a.id desc
  limit least(greatest(coalesce(p_limite, 50), 1), 200);
$$;

-- =====================================================================
-- Pendências: manutenções vencidas/próximas e documentos a vencer.
-- Mesma regra da agenda da tela (serviço mais recente por veículo; baixa conferida depois).
-- Usada pelo contador do menu e pelo aviso diário.
-- =====================================================================
create or replace function public.frota_pendencias(p_hoje date default null, p_dias integer default 30)
returns table (origem text, referencia uuid, veiculo_id uuid, placa text, descricao text,
               vencimento date, km_previsto integer, km_atual integer, situacao text)
language sql stable security invoker set search_path = '' as $$
  with base as (
    select coalesce(p_hoje, (now() at time zone 'America/Fortaleza')::date) as hoje,
           greatest(coalesce(p_dias, 30), 0) as dias
  ),
  ativos as (select v.* from public.frota_veiculos v where v.ativo),
  leitura as (
    select a.id as veiculo_id, coalesce((
      select l.km from public.frota_lancamentos l, base
      where l.veiculo_id = a.id and l.km is not null and l.data <= base.hoje
      order by l.data desc, l.km desc limit 1), a.km_inicial) as km
    from ativos a
  ),
  manut as (
    select l.*, case
      when nullif(btrim(l.categoria), '') is null
        or lower(regexp_replace(btrim(l.categoria), '\s+', ' ', 'g')) in ('preventiva', 'corretiva')
      then lower(regexp_replace(btrim(coalesce(l.descricao, '')), '\s+', ' ', 'g'))
      else lower(regexp_replace(btrim(l.categoria), '\s+', ' ', 'g')) end as chave
    from public.frota_lancamentos l, base
    where l.tipo = 'manutencao' and l.data <= base.hoje and l.veiculo_id in (select id from ativos)
  ),
  ultimos as (
    select distinct on (m.veiculo_id, m.chave) m.*
    from manut m order by m.veiculo_id, m.chave, m.data desc, m.criado_em desc
  ),
  previstas as (
    select u.*, le.km as km_atual
    from ultimos u join leitura le on le.veiculo_id = u.veiculo_id
    where (u.proxima_data is not null or u.proximo_km is not null)
      and u.previsao_dispensada_em is null
      and not exists (select 1 from public.frota_lancamentos r where r.atende_previsao_id = u.id)
  )
  select 'manutencao', p.id, p.veiculo_id, a.placa::text, p.descricao::text, p.proxima_data, p.proximo_km, p.km_atual,
    case when (p.proxima_data is not null and p.proxima_data <= base.hoje) or (p.proximo_km is not null and p.proximo_km <= p.km_atual)
      then 'vencido' else 'proximo' end
  from previstas p join ativos a on a.id = p.veiculo_id, base
  where (p.proxima_data is not null and p.proxima_data <= base.hoje + base.dias)
     or (p.proximo_km is not null and p.proximo_km - p.km_atual <= 500)
  union all
  select 'documento', d.id, d.veiculo_id, coalesce(a.placa, d.condutor)::text,
    concat_ws(' · ', case d.tipo when 'ipva' then 'IPVA' when 'licenciamento' then 'Licenciamento' when 'seguro' then 'Seguro'
      when 'cnh' then 'CNH' when 'vistoria' then 'Vistoria' when 'tacografo' then 'Tacógrafo' else 'Documento' end,
      nullif(btrim(d.descricao), ''), case when d.tipo = 'cnh' then d.condutor end),
    d.vencimento, null::integer, null::integer,
    case when d.vencimento < base.hoje then 'vencido' else 'proximo' end
  from public.frota_vencimentos d
  left join public.frota_veiculos a on a.id = d.veiculo_id, base
  where d.concluido_em is null and (a.id is null or a.ativo)
    and d.vencimento <= base.hoje + greatest(d.antecedencia_dias, 0);
$$;

-- =====================================================================
-- moviTec: o técnico lança o abastecimento do veículo que está usando.
-- O técnico não tem acesso às tabelas da frota; só a estas funções, que conferem
-- que ele é um técnico ativo e gravam com origem "movitec".
-- =====================================================================
create or replace function public.frota_tecnico_id()
returns bigint language sql stable security definer set search_path = '' as $$
  select t.id from public.campo_tecnicos t
  where t.user_id = (select auth.uid()) and coalesce(t.status, 'ativo') <> 'inativo'
  order by t.id limit 1;
$$;

create or replace function public.frota_acesso()
returns text language sql stable security definer set search_path = '' as $$
  select case
    when public.frota_permitido('editar') then 'editar'
    when public.frota_permitido('ver') then 'ver'
    when public.frota_tecnico_id() is not null then 'tecnico'
  end;
$$;

create or replace function public.frota_campo_veiculos()
returns table (id uuid, placa text, modelo text, marca text, tipo text, combustivel_padrao text, tanque_litros numeric,
               meu boolean, ultimo_km integer, ultima_data date, ultimo_combustivel text, ultimo_posto text, ultimo_preco numeric)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tec bigint := public.frota_tecnico_id();
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec podem lançar abastecimentos.' using errcode = '42501';
  end if;
  return query
  select v.id, v.placa::text, v.modelo::text, v.marca::text, v.tipo::text, v.combustivel_padrao::text, v.tanque_litros,
    coalesce(v.tecnico_id = v_tec, false), coalesce(lk.km, v.km_inicial), lk.data,
    ab.combustivel::text, ab.fornecedor::text, ab.preco_litro
  from public.frota_veiculos v
  left join lateral (select l.km, l.data from public.frota_lancamentos l
    where l.veiculo_id = v.id and l.km is not null order by l.data desc, l.km desc limit 1) lk on true
  left join lateral (select l.combustivel, l.fornecedor, l.preco_litro from public.frota_lancamentos l
    where l.veiculo_id = v.id and l.tipo = 'abastecimento' order by l.data desc, l.criado_em desc limit 1) ab on true
  where v.ativo
  order by coalesce(v.tecnico_id = v_tec, false) desc, v.placa;
end;
$$;

create or replace function public.frota_campo_abastecer(
  p_id uuid, p_veiculo_id uuid, p_km integer, p_litros numeric, p_preco_litro numeric, p_valor numeric,
  p_combustivel text, p_tanque_cheio boolean default null, p_posto text default null, p_forma_pagamento text default null,
  p_observacoes text default null, p_anexos jsonb default '[]'::jsonb, p_data date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_tec bigint := public.frota_tecnico_id();
  v_nome varchar(200);
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_data date := coalesce(p_data, (now() at time zone 'America/Fortaleza')::date);
  v_veiculo public.frota_veiculos%rowtype;
  v_existente public.frota_lancamentos%rowtype;
  v_ult_km integer;
  v_ult_data date;
  v_motivos text[] := '{}';
  v_anexos jsonb := coalesce(p_anexos, '[]'::jsonb);
  v_linha public.frota_lancamentos%rowtype;
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec podem lançar abastecimentos.' using errcode = '42501';
  end if;
  if p_id is null then raise exception 'Identificador do lançamento ausente.' using errcode = '22023'; end if;

  -- reenvio do mesmo formulário (sinal fraco no posto): devolve o que já foi gravado
  select * into v_existente from public.frota_lancamentos l where l.id = p_id;
  if found then
    if v_existente.tecnico_id = v_tec and v_existente.origem = 'movitec' then
      return jsonb_build_object('id', v_existente.id, 'data', v_existente.data, 'valor', v_existente.valor,
        'conferir_motivo', v_existente.conferir_motivo, 'repetido', true);
    end if;
    raise exception 'Este identificador já foi usado em outro lançamento.' using errcode = '23505';
  end if;

  select * into v_veiculo from public.frota_veiculos v where v.id = p_veiculo_id and v.ativo;
  if not found then raise exception 'Veículo não encontrado ou inativo.' using errcode = '23503'; end if;
  if v_data > v_hoje or v_data < v_hoje - 3 then
    raise exception 'A data do abastecimento precisa ser de hoje ou dos últimos 3 dias.' using errcode = '23514';
  end if;
  if p_km is null or p_km < 0 or p_km > 9999999 then
    raise exception 'Informe o odômetro do veículo.' using errcode = '23514';
  end if;
  if p_litros is null or p_preco_litro is null or p_valor is null or p_litros <= 0 or p_preco_litro <= 0 then
    raise exception 'Informe litros, preço por litro e total.' using errcode = '23514';
  end if;
  if round(p_litros, 3) <> p_litros or round(p_preco_litro, 4) <> p_preco_litro or round(p_valor, 2) <> p_valor
     or p_valor <> round(p_litros * p_preco_litro, 2) then
    raise exception 'O total não confere com litros × preço por litro.' using errcode = '23514';
  end if;
  if nullif(btrim(coalesce(p_combustivel, '')), '') is null then
    raise exception 'Informe o combustível.' using errcode = '23514';
  end if;
  if jsonb_typeof(v_anexos) <> 'array' or jsonb_array_length(v_anexos) > 5 or exists (
    select 1 from jsonb_array_elements(v_anexos) a
    where jsonb_typeof(a) <> 'object' or coalesce(a ->> 'chave', '') !~ '^frota/[0-9]{4}/[0-9]{2}/[A-Za-z0-9_-]+\.(jpg|png|webp)$'
  ) then
    raise exception 'Fotos do comprovante inválidas.' using errcode = '22023';
  end if;

  -- odômetro estranho não trava o técnico no posto: grava e marca para o escritório conferir
  select l.km, l.data into v_ult_km, v_ult_data from public.frota_lancamentos l
  where l.veiculo_id = v_veiculo.id and l.km is not null and l.data <= v_data
  order by l.data desc, l.km desc limit 1;
  if v_ult_km is null then
    if p_km < v_veiculo.km_inicial then
      v_motivos := v_motivos || format('Odômetro abaixo do cadastro do veículo (%s km).', replace(to_char(v_veiculo.km_inicial, 'FM9,999,999'), ',', '.'));
    end if;
  elsif p_km < v_ult_km then
    v_motivos := v_motivos || format('Odômetro menor que a última leitura (%s km em %s).', replace(to_char(v_ult_km, 'FM9,999,999'), ',', '.'), to_char(v_ult_data, 'DD/MM'));
  elsif p_km - v_ult_km > greatest(1500, (v_data - v_ult_data) * 600) then
    v_motivos := v_motivos || format('Salto de %s km desde a última leitura (%s).', replace(to_char(p_km - v_ult_km, 'FM9,999,999'), ',', '.'), to_char(v_ult_data, 'DD/MM'));
  end if;
  if v_veiculo.tanque_litros is not null and p_litros > v_veiculo.tanque_litros * 1.05 then
    v_motivos := v_motivos || format('Litros acima da capacidade do tanque (%s L).', replace(trim_scale(v_veiculo.tanque_litros)::text, '.', ','));
  end if;

  select left(t.nome, 200) into v_nome from public.campo_tecnicos t where t.id = v_tec;

  insert into public.frota_lancamentos (
    id, veiculo_id, tipo, data, km, valor, litros, preco_litro, combustivel, tanque_cheio, fornecedor,
    forma_pagamento, responsavel, condutor, tecnico_id, origem, conferir_motivo, anexos, observacoes)
  values (
    p_id, v_veiculo.id, 'abastecimento', v_data, p_km, p_valor, p_litros, p_preco_litro, left(btrim(p_combustivel), 200),
    p_tanque_cheio, left(nullif(btrim(coalesce(p_posto, '')), ''), 200), left(nullif(btrim(coalesce(p_forma_pagamento, '')), ''), 200),
    v_nome, v_nome, v_tec, 'movitec', left(nullif(array_to_string(v_motivos, ' '), ''), 300), v_anexos,
    left(nullif(btrim(coalesce(p_observacoes, '')), ''), 2000))
  returning * into v_linha;

  return jsonb_build_object('id', v_linha.id, 'data', v_linha.data, 'valor', v_linha.valor,
    'conferir_motivo', v_linha.conferir_motivo, 'repetido', false);
end;
$$;

create or replace function public.frota_campo_meus(p_limite integer default 20)
returns table (id uuid, data date, placa text, modelo text, km integer, litros numeric, valor numeric,
               combustivel text, conferir_motivo text, fotos integer, criado_em timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tec bigint := public.frota_tecnico_id();
begin
  if v_tec is null then
    raise exception 'Só técnicos ativos do moviTec podem ver os abastecimentos.' using errcode = '42501';
  end if;
  return query
  select l.id, l.data, v.placa::text, v.modelo::text, l.km, l.litros, l.valor, l.combustivel::text,
    l.conferir_motivo::text, jsonb_array_length(l.anexos), l.criado_em
  from public.frota_lancamentos l join public.frota_veiculos v on v.id = l.veiculo_id
  where l.tecnico_id = v_tec and l.origem = 'movitec'
  order by l.criado_em desc
  limit least(greatest(coalesce(p_limite, 20), 1), 50);
end;
$$;

-- =====================================================================
-- Aviso diário da frota no WhatsApp: trava por dia e destino (só o servidor grava)
-- =====================================================================
create table if not exists public.frota_avisos_envios (
  id bigint generated always as identity primary key,
  dia date not null,
  destino text not null,
  status text not null default 'enviando',
  manual boolean not null default false,
  vencidos integer not null default 0,
  proximos integer not null default 0,
  erro text,
  wa_id text,
  criado_em timestamptz not null default now(),
  enviado_em timestamptz,
  unique (dia, destino)
);
-- RLS ligado e nenhuma regra: só o servidor (chave de serviço) lê e grava.
alter table public.frota_avisos_envios enable row level security;

-- =====================================================================
-- Permissões
-- =====================================================================
do $$
declare
  tabela text;
  regra record;
begin
  foreach tabela in array array['frota_veiculos', 'frota_lancamentos', 'frota_vencimentos', 'frota_planos'] loop
    execute format('alter table public.%I enable row level security', tabela);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', tabela);
    for regra in select * from (values
      ('frota_leitura',  'for select to authenticated using ((select public.frota_permitido(''ver'')))'),
      ('frota_insercao', 'for insert to authenticated with check ((select public.frota_permitido(''editar'')))'),
      ('frota_edicao',   'for update to authenticated using ((select public.frota_permitido(''editar''))) with check ((select public.frota_permitido(''editar'')))'),
      ('frota_exclusao', 'for delete to authenticated using ((select public.frota_permitido(''excluir'')))')
    ) as r(nome, corpo) loop
      if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = tabela and policyname = regra.nome) then
        execute format('create policy %I on public.%I %s', regra.nome, tabela, regra.corpo);
      end if;
    end loop;
  end loop;
end;
$$;


grant execute on function public.frota_historico(text, integer) to authenticated;
grant execute on function public.frota_pendencias(date, integer) to authenticated;
grant execute on function public.frota_acesso() to authenticated;
grant execute on function public.frota_campo_veiculos() to authenticated;
grant execute on function public.frota_campo_abastecer(uuid, uuid, integer, numeric, numeric, numeric, text, boolean, text, text, text, jsonb, date) to authenticated;
grant execute on function public.frota_campo_meus(integer) to authenticated;

notify pgrst, 'reload schema';
commit;
