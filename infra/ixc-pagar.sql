-- ============================================================================
-- CONTAS A PAGAR: MoviOne → IXC · Etapa 1 (espelho, vínculo e de-para)
-- ----------------------------------------------------------------------------
-- O controle do contas a pagar fica no MoviOne; o IXC passa a receber os
-- títulos e as baixas (Etapa 2). Esta etapa só lê o IXC e prepara o terreno:
--  * ixc_apagar: espelho dos títulos a pagar do IXC (fn_apagar) com vencimento
--    desde ixc_sync_config.pagar_desde, gravado pelo servidor (api/_ixc_pagar.js);
--  * ixc_fornecedores, ixc_plano_contas, ixc_contas_bancarias: os nomes que o
--    IXC usa (fornecedor, conta contábil do planejamento analítico, conta de
--    pagamento). Sem CPF/CNPJ, contato, endereço ou dado bancário;
--  * ixc_apagar_vinculos: qual título do MoviOne é qual título do IXC.
--    Automático quando é o único par de mesmo valor e vencimento próximo;
--    a dúvida fica para a equipe decidir na tela;
--  * ixc_depara_plano / ixc_depara_contas: plano do MoviOne → conta contábil e
--    fornecedor do IXC; banco do MoviOne → conta de pagamento do IXC. A tela
--    sugere a partir dos títulos vinculados; vale o que a equipe confirmar.
-- Só aditivo (if not exists / create or replace). Leitura: quem vê o financeiro.
-- Gravação: o servidor (service role) e as funções abaixo, que conferem quem chama.
-- ============================================================================

-- ---------- espelho do IXC ----------
create table if not exists public.ixc_apagar (
  id bigint primary key,                          -- fn_apagar.id
  status text,                                    -- A aberto, F pago, P pago em parte, C cancelado
  valor numeric(14,2) not null default 0,
  valor_aberto numeric(14,2) not null default 0,
  valor_pago numeric(14,2) not null default 0,
  valor_total_pago numeric(14,2) not null default 0,
  valor_cancelado numeric(14,2) not null default 0,
  data_emissao date,
  data_vencimento date,
  data_pagamento date,
  data_cancelamento date,
  ixc_fornecedor_id bigint,                       -- fn_apagar.id_fornecedor
  ixc_conta_id bigint,                            -- fn_apagar.id_conta (planejamento analítico = conta contábil)
  ixc_contas_id bigint,                           -- fn_apagar.id_contas (conta de pagamento)
  tipo_pagamento text,
  liberado text,
  previsao text,
  filial_id bigint,
  obs text,
  hash text,                                      -- o servidor só regrava o que mudou
  removido_no_ixc boolean not null default false, -- sumiu da leitura completa do IXC
  lido_em timestamptz not null default now(),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists ixc_apagar_venc_idx on public.ixc_apagar (data_vencimento);
comment on table public.ixc_apagar is 'Espelho do contas a pagar do IXC (fn_apagar), só leitura. Gravado por api/_ixc_pagar.js.';

create table if not exists public.ixc_fornecedores (
  id bigint primary key,
  razao text,
  fantasia text,
  ativo text,
  tipo_pessoa text,
  ixc_conta_id bigint,                            -- conta contábil do fornecedor no IXC
  lido_em timestamptz not null default now()
);
comment on table public.ixc_fornecedores is 'Fornecedores do IXC (só nome, situação e conta contábil). Sem CPF/CNPJ, contato ou endereço.';

create table if not exists public.ixc_plano_contas (
  id bigint primary key,                          -- planejamento_analitico.id
  descricao text,
  ixc_grupo_id bigint,                            -- planejamento.id
  grupo text,
  grupo_codigo text,
  tipo text,
  ativo text,
  lido_em timestamptz not null default now()
);
comment on table public.ixc_plano_contas is 'Contas contábeis do IXC (planejamento analítico) dos grupos que o contas a pagar usa.';

create table if not exists public.ixc_contas_bancarias (
  id bigint primary key,                          -- contas.id
  descricao text,
  tipo_conta text,
  ativo text,
  lido_em timestamptz not null default now()
);
comment on table public.ixc_contas_bancarias is 'Contas de pagamento do IXC (só id, nome, tipo e situação; sem agência, número ou chaves de integração).';

-- ---------- vínculo e de-para ----------
create table if not exists public.ixc_apagar_vinculos (
  id bigserial primary key,
  ixc_apagar_id bigint not null references public.ixc_apagar(id),
  lancamento_id bigint not null,                  -- lancamentos.id (o título, nunca a baixa parcial)
  tipo text not null default 'par' check (tipo in ('par', 'grupo')),
  situacao text not null default 'confirmado' check (situacao in ('sugerido', 'confirmado', 'recusado')),
  regra text,
  dias integer,                                   -- diferença de vencimento entre os dois
  decidido_em timestamptz,
  decidido_por text,
  criado_em timestamptz not null default now(),
  unique (ixc_apagar_id, lancamento_id)
);
create unique index if not exists ixc_apagar_vinc_lanc_um on public.ixc_apagar_vinculos (lancamento_id) where situacao = 'confirmado';
create index if not exists ixc_apagar_vinc_sit_idx on public.ixc_apagar_vinculos (situacao);
comment on table public.ixc_apagar_vinculos is 'Título do MoviOne x título do IXC. Confirmado: automático (único par) ou pela equipe. Recusado não volta sozinho. A dúvida não fica gravada: sai de ixc_pagar_candidatos.';

create table if not exists public.ixc_depara_plano (
  plano text primary key,                         -- plano do MoviOne, como fica no título ("5.3.7 Pro-Labores")
  ixc_conta_id bigint,                            -- conta contábil no IXC
  ixc_fornecedor_id bigint,                       -- fornecedor padrão no IXC
  varios_fornecedores boolean not null default false,   -- o lançamento escolhe o fornecedor
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
comment on table public.ixc_depara_plano is 'Plano do MoviOne -> conta contábil e fornecedor do IXC (confirmado pela equipe).';

create table if not exists public.ixc_depara_contas (
  banco_id bigint primary key,                    -- bancos.id do MoviOne
  ixc_contas_id bigint,                           -- conta de pagamento no IXC
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
comment on table public.ixc_depara_contas is 'Banco do MoviOne -> conta de pagamento do IXC (confirmado pela equipe).';

-- ---------- configuração ----------
alter table public.ixc_sync_config add column if not exists pagar_modo text not null default 'desligado';
-- desde quando o envio automático vale (o resto do envio está em ixc-pagar-envio.sql)
alter table public.ixc_sync_config add column if not exists pagar_envio_desde timestamptz;
alter table public.ixc_sync_config add column if not exists pagar_desde date not null default date '2026-01-01';
-- "começar do zero" (escolha do administrador em 23/12/2026: 01/01/2027, quando todas as contas
-- do IXC passam a sair do MoviOne): os meses de antes e as listas do que é de antes somem da
-- tela. O que ainda está aberto de antes continua sendo lido, ligado e baixado
alter table public.ixc_sync_config add column if not exists pagar_conta_desde date;
alter table public.ixc_sync_config add column if not exists pagar_em timestamptz;
alter table public.ixc_sync_config add column if not exists pagar_resultado jsonb;
alter table public.ixc_sync_config add column if not exists pagar_rodando_desde timestamptz;
alter table public.ixc_sync_config add column if not exists pagar_apoio_em timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ixc_sync_config_pagar_modo_chk') then
    -- previa = só lê o IXC (Etapa 1); teste e ativo = grava no IXC (Etapa 2)
    alter table public.ixc_sync_config add constraint ixc_sync_config_pagar_modo_chk
      check (pagar_modo in ('desligado', 'previa', 'teste', 'ativo'));
  end if;
end $$;

-- ---------- quem pode ----------
create or replace function public.ixc_pagar_pode_ler() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.role(), '') = 'service_role' or session_user in ('postgres', 'supabase_admin')
      or (coalesce(public.meu_perfil(), '') in ('admin', 'operador', 'visualizador') and public.pode_modulo('financeiro'))
$$;
create or replace function public.ixc_pagar_pode_editar() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.role(), '') = 'service_role' or session_user in ('postgres', 'supabase_admin')
      or (coalesce(public.meu_perfil(), '') in ('admin', 'operador') and public.pode_modulo_editar('financeiro'))
$$;

alter table public.ixc_apagar enable row level security;
alter table public.ixc_fornecedores enable row level security;
alter table public.ixc_plano_contas enable row level security;
alter table public.ixc_contas_bancarias enable row level security;
alter table public.ixc_apagar_vinculos enable row level security;
alter table public.ixc_depara_plano enable row level security;
alter table public.ixc_depara_contas enable row level security;
do $$
declare t text;
begin
  foreach t in array array['ixc_apagar', 'ixc_fornecedores', 'ixc_plano_contas', 'ixc_contas_bancarias',
                           'ixc_apagar_vinculos', 'ixc_depara_plano', 'ixc_depara_contas'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_ler') then
      execute format('create policy %I on public.%I for select to authenticated using (public.ixc_pagar_pode_ler())', t || '_ler', t);
    end if;
  end loop;
end $$;

-- ---------- os dois lados da conciliação ----------
-- Títulos do MoviOne: tipo pagar, não apagado nem cancelado. A baixa parcial
-- não é título (o valor dela soma no título de origem) e os juros/multa da
-- baixa ficam de fora (no IXC eles são acréscimo da própria baixa).
-- Sem "security definer": chamada direto, vale a política da tabela lancamentos.
create or replace function public.ixc_pagar_titulos_movione(p_desde date)
returns table (id bigint, data date, status text, valor numeric, plano text, conta_id bigint, conta text,
               historico text, data_efetivacao date, parcial boolean)
language sql stable set search_path = public as $$
  with filhos as (
    select f.parcial_de as pai, sum(coalesce(f.pago, 0)) as pago
    from lancamentos f
    where f.tipo = 'pagar' and not f.deletado and f.parcial_de is not null
      and f.status = 'Pago' and not coalesce(f.cancelado, false)
    group by f.parcial_de
  )
  select l.id, l.data, l.status,
         round(coalesce(nullif(l.valor_total_titulo, 0),
               case when l.status = 'Pago' then coalesce(l.pago, 0) else coalesce(l.a_pagar, 0) end + coalesce(fi.pago, 0)), 2),
         l.plano, l.conta_id, l.conta, l.historico, l.data_efetivacao,
         coalesce(l.parcial, false) or fi.pai is not null
  from lancamentos l
  left join filhos fi on fi.pai = l.id
  where l.tipo = 'pagar' and l.origem is distinct from 'ixc' and not l.deletado and l.parcial_de is null
    and coalesce(l.status, '') <> 'Cancelado' and not coalesce(l.cancelado, false)
    and l.data >= p_desde
    -- juros e multa separados na hora de pagar: antes do envio automático iam dentro da baixa
    -- à mão no IXC (não são título); desde o início dele, contam como título (podem ter par lá)
    and (coalesce(l.historico, '') !~* '^\s*(juros|multa)\s+ref'
         or l.created_at >= (select c.pagar_envio_desde from ixc_sync_config c where c.id = 1))
$$;

-- Títulos do IXC que contam: não cancelados, não previsão, ainda no IXC.
create or replace function public.ixc_pagar_titulos_ixc(p_desde date)
returns setof public.ixc_apagar
language sql stable set search_path = public as $$
  select a.* from ixc_apagar a
  where not a.removido_no_ixc and coalesce(a.status, '') <> 'C' and coalesce(a.previsao, 'N') <> 'S'
    and a.data_vencimento >= p_desde and a.valor > 0
$$;

-- ---------- conciliação ----------
-- Candidatos: títulos ainda sem vínculo confirmado dos dois lados, mesmo valor
-- (o do título, ou o que foi pago no IXC, se ele já está quitado: num título pago
-- em parte, o pago até agora bate por acaso com outra conta) e vencimento a até 7
-- dias, sem os pares que a equipe recusou. Sem "security definer" (vale a política
-- das tabelas).
create or replace function public.ixc_pagar_candidatos(p_desde date)
returns table (ixc_id bigint, lanc_id bigint, dias integer)
language sql stable set search_path = public as $$
  with m as (
    select t.id, t.data, t.valor from public.ixc_pagar_titulos_movione(p_desde) t
    where t.valor > 0
      and not exists (select 1 from ixc_apagar_vinculos v where v.lancamento_id = t.id and v.situacao = 'confirmado')
  ), i as (
    select a.id, a.data_vencimento as data, a.valor, case when a.status = 'F' then a.valor_total_pago else 0 end as pago from public.ixc_pagar_titulos_ixc(p_desde) a
    where not exists (select 1 from ixc_apagar_vinculos v where v.ixc_apagar_id = a.id and v.situacao = 'confirmado')
  )
  select i.id, m.id, abs(m.data - i.data)
  from i
  join m on (abs(m.valor - i.valor) <= 0.01 or (i.pago > 0 and abs(m.valor - i.pago) <= 0.01))
        and abs(m.data - i.data) <= 7
  where not exists (select 1 from ixc_apagar_vinculos v
                    where v.ixc_apagar_id = i.id and v.lancamento_id = m.id and v.situacao = 'recusado')
$$;

-- Par automático: o ÚNICO candidato dos dois lados, ou o de vencimento mais
-- próximo sem empate dos dois lados. Repete enquanto achar par (tirar um par
-- resolve outros). O que sobra com candidato é dúvida: não fica gravado, a
-- tela calcula na hora (ixc_pagar_candidatos). Confirmado e recusado nunca são
-- desfeitos aqui.
create or replace function public.ixc_pagar_conciliar()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_desde date;
  v_n int;
  v_auto int := 0;
  v_passo int := 0;
  v_res jsonb;
begin
  if not public.ixc_pagar_pode_editar() then
    raise exception 'Seu usuário não pode alterar o contas a pagar' using errcode = '42501';
  end if;
  select pagar_desde into v_desde from ixc_sync_config where id = 1;
  v_desde := coalesce(v_desde, date '2026-01-01');

  loop
    v_passo := v_passo + 1;
    with c as (select * from public.ixc_pagar_candidatos(v_desde)),
    r as (
      select c.*, count(*) over (partition by c.ixc_id) as n_i, count(*) over (partition by c.lanc_id) as n_m,
             min(c.dias) over (partition by c.ixc_id) as min_i, min(c.dias) over (partition by c.lanc_id) as min_m
      from c
    ), r2 as (
      select r.*, count(*) filter (where r.dias = r.min_i) over (partition by r.ixc_id) as k_i,
                  count(*) filter (where r.dias = r.min_m) over (partition by r.lanc_id) as k_m
      from r
    ), ins as (
      insert into ixc_apagar_vinculos (ixc_apagar_id, lancamento_id, tipo, situacao, regra, dias, decidido_em, decidido_por)
      select ixc_id, lanc_id, 'par', 'confirmado',
             case when n_i = 1 and n_m = 1 then 'único par' else 'vencimento mais próximo' end, dias, now(), 'automático'
      from r2
      where (n_i = 1 and n_m = 1) or (dias = min_i and dias = min_m and k_i = 1 and k_m = 1)
      on conflict (ixc_apagar_id, lancamento_id) do nothing
      returning 1
    )
    select count(*) into v_n from ins;
    exit when v_n = 0;
    v_auto := v_auto + v_n;
    exit when v_passo >= 6;
  end loop;

  with c as (select * from public.ixc_pagar_candidatos(v_desde))
  select jsonb_build_object(
    'automaticos', v_auto,
    'duvidas', (select count(distinct c.ixc_id) from c),
    'vinculados', (select count(distinct v.ixc_apagar_id) from ixc_apagar_vinculos v
                   join public.ixc_pagar_titulos_ixc(v_desde) a on a.id = v.ixc_apagar_id where v.situacao = 'confirmado'),
    'so_ixc', (select count(*) from public.ixc_pagar_titulos_ixc(v_desde) a
               where not exists (select 1 from ixc_apagar_vinculos v where v.ixc_apagar_id = a.id and v.situacao = 'confirmado')
                 and not exists (select 1 from c where c.ixc_id = a.id)),
    'so_movione', (select count(*) from public.ixc_pagar_titulos_movione(v_desde) t
               where t.valor > 0
                 and not exists (select 1 from ixc_apagar_vinculos v where v.lancamento_id = t.id and v.situacao = 'confirmado')
                 and not exists (select 1 from c where c.lanc_id = t.id))
  ) into v_res;
  return v_res;
end $$;

-- ---------- painel da tela (Contas a Pagar › IXC) ----------
create or replace function public.ixc_pagar_painel(p_mes text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cfg record;
  v_desde date;
  v_ini date;
  v_fim date;
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_out jsonb;
begin
  if not public.ixc_pagar_pode_ler() then
    raise exception 'Seu usuário não vê o financeiro' using errcode = '42501';
  end if;
  select pagar_modo, pagar_desde, pagar_conta_desde, pagar_em, pagar_resultado, pagar_apoio_em into v_cfg from ixc_sync_config where id = 1;
  v_desde := coalesce(v_cfg.pagar_desde, date '2026-01-01');
  v_ini := case when coalesce(p_mes, '') ~ '^\d{4}-(0[1-9]|1[0-2])$' then to_date(p_mes || '-01', 'YYYY-MM-DD')
                else date_trunc('month', v_hoje)::date end;
  v_fim := (v_ini + interval '1 month')::date;

  with
  m as (select * from public.ixc_pagar_titulos_movione(v_desde) where valor > 0),
  i as (select a.*, coalesce(nullif(f.fantasia, ''), f.razao) as fornecedor, pc.descricao as conta_nome, cb.descricao as contas_nome
        from public.ixc_pagar_titulos_ixc(v_desde) a
        left join ixc_fornecedores f on f.id = a.ixc_fornecedor_id
        left join ixc_plano_contas pc on pc.id = a.ixc_conta_id
        left join ixc_contas_bancarias cb on cb.id = a.ixc_contas_id),
  vc as (select v.* from ixc_apagar_vinculos v where v.situacao = 'confirmado'),
  vs as (select c.ixc_id as ixc_apagar_id, c.lanc_id as lancamento_id, c.dias from public.ixc_pagar_candidatos(v_desde) c),
  jm as (select m.id, jsonb_build_object('id', m.id, 'venc', m.data, 'valor', m.valor, 'status', m.status,
                 'plano', m.plano, 'conta', m.conta, 'hist', left(coalesce(m.historico, ''), 90),
                 'pago_em', m.data_efetivacao, 'parcial', m.parcial) as j, m.data, m.valor from m),
  ji as (select i.id, jsonb_build_object('id', i.id, 'venc', i.data_vencimento, 'valor', i.valor,
                 'pago', i.valor_total_pago, 'status', i.status, 'pago_em', i.data_pagamento,
                 'fornecedor', i.fornecedor, 'conta', i.conta_nome, 'conta_pag', i.contas_nome,
                 'obs', left(coalesce(i.obs, ''), 90)) as j, i.data_vencimento as data, i.valor from i),
  ult as (select greatest(date_trunc('month', v_hoje)::date + 31,
                          coalesce((select max(data_vencimento) from i), v_desde)) as d),
  -- os meses da tela: desde a leitura ou, começando do zero, desde a data combinada (até ela
  -- chegar, desde o mês de hoje)
  meses as (select generate_series(date_trunc('month', greatest(v_desde, least(coalesce(v_cfg.pagar_conta_desde, v_desde), date_trunc('month', v_hoje)::date)))::date,
                                   (select d from ult), interval '1 month')::date as mes),
  resumo as (
    select to_char(ms.mes, 'YYYY-MM') as mes,
      (select count(*) from i where date_trunc('month', i.data_vencimento) = ms.mes) as ixc,
      (select coalesce(sum(i.valor), 0) from i where date_trunc('month', i.data_vencimento) = ms.mes) as ixc_valor,
      (select count(*) from m where date_trunc('month', m.data) = ms.mes) as mov,
      (select coalesce(sum(m.valor), 0) from m where date_trunc('month', m.data) = ms.mes) as mov_valor,
      (select count(*) from i where date_trunc('month', i.data_vencimento) = ms.mes
          and exists (select 1 from vc where vc.ixc_apagar_id = i.id)) as vinculados,
      (select count(*) from i where date_trunc('month', i.data_vencimento) = ms.mes
          and exists (select 1 from vs where vs.ixc_apagar_id = i.id)) as duvidas,
      (select count(*) from i where date_trunc('month', i.data_vencimento) = ms.mes
          and not exists (select 1 from vc where vc.ixc_apagar_id = i.id)
          and not exists (select 1 from vs where vs.ixc_apagar_id = i.id)) as so_ixc,
      (select count(*) from m where date_trunc('month', m.data) = ms.mes
          and not exists (select 1 from vc where vc.lancamento_id = m.id)
          and not exists (select 1 from vs where vs.lancamento_id = m.id)) as so_mov
    from meses ms
  ),
  -- de-para: o que os títulos já vinculados dizem
  pares as (
    select m.plano, m.conta_id as banco_id, m.status as mov_status, a.status as ixc_status,
           a.ixc_conta_id, a.ixc_fornecedor_id, a.ixc_contas_id
    from vc join m on m.id = vc.lancamento_id join ixc_apagar a on a.id = vc.ixc_apagar_id
  ),
  planos as (select m.plano, count(*) as titulos from m where m.plano is not null group by m.plano),
  dp as (
    select p.plano, p.titulos,
      (select count(*) from pares x where x.plano = p.plano) as pares,
      (select count(distinct x.ixc_fornecedor_id) from pares x where x.plano = p.plano) as n_fornecedores,
      (select coalesce(jsonb_agg(jsonb_build_object('id', z.ixc_conta_id, 'n', z.n) order by z.n desc, z.ixc_conta_id), '[]')
         from (select x.ixc_conta_id, count(*) as n from pares x where x.plano = p.plano and x.ixc_conta_id is not null
               group by x.ixc_conta_id order by count(*) desc, x.ixc_conta_id limit 4) z) as contas,
      (select coalesce(jsonb_agg(jsonb_build_object('id', z.ixc_fornecedor_id, 'n', z.n) order by z.n desc, z.ixc_fornecedor_id), '[]')
         from (select x.ixc_fornecedor_id, count(*) as n from pares x where x.plano = p.plano and x.ixc_fornecedor_id is not null
               group by x.ixc_fornecedor_id order by count(*) desc, x.ixc_fornecedor_id limit 6) z) as fornecedores,
      d.ixc_conta_id as conf_conta, d.ixc_fornecedor_id as conf_fornecedor, d.varios_fornecedores as conf_varios,
      d.atualizado_por as conf_por, d.atualizado_em as conf_em
    from planos p left join ixc_depara_plano d on d.plano = p.plano
  ),
  -- todas as contas do MoviOne (o par vale para o pagar agora e para o receber depois)
  bancos_usados as (select bb.id as banco_id, bb.nome, (select count(*) from m where m.conta_id = bb.id) as titulos from bancos bb),
  dc as (
    select b.banco_id, b.nome, b.titulos,
      (select count(*) from pares x where x.banco_id = b.banco_id and x.mov_status = 'Pago' and x.ixc_contas_id is not null) as pares,
      (select coalesce(jsonb_agg(jsonb_build_object('id', z.ixc_contas_id, 'n', z.n) order by z.n desc, z.ixc_contas_id), '[]')
         from (select x.ixc_contas_id, count(*) as n from pares x where x.banco_id = b.banco_id and x.mov_status = 'Pago'
                 and x.ixc_contas_id is not null group by x.ixc_contas_id order by count(*) desc, x.ixc_contas_id limit 4) z) as contas,
      d.ixc_contas_id as conf_contas, d.atualizado_por as conf_por, d.atualizado_em as conf_em
    from bancos_usados b left join ixc_depara_contas d on d.banco_id = b.banco_id
  )
  select jsonb_build_object(
    'mes', to_char(v_ini, 'YYYY-MM'),
    'config', jsonb_build_object('modo', coalesce(v_cfg.pagar_modo, 'desligado'), 'desde', v_desde, 'conta_desde', v_cfg.pagar_conta_desde, 'em', v_cfg.pagar_em,
                                 'resultado', v_cfg.pagar_resultado, 'apoio_em', v_cfg.pagar_apoio_em),
    'pode_editar', public.ixc_pagar_pode_editar(),
    'meses', coalesce((select jsonb_agg(to_jsonb(r) order by r.mes) from resumo r), '[]'),
    'pares', coalesce((
      select jsonb_agg(jsonb_build_object('ixc', ji.j, 'mov', x.mov, 'regra', x.regra, 'por', x.por, 'em', x.em) order by ji.data, ji.id)
      from ji join (
        select vc.ixc_apagar_id, jsonb_agg(jm.j order by jm.data, jm.id) as mov, max(vc.regra) as regra,
               max(vc.decidido_por) as por, max(vc.decidido_em) as em
        from vc join jm on jm.id = vc.lancamento_id group by vc.ixc_apagar_id
      ) x on x.ixc_apagar_id = ji.id
      where ji.data >= v_ini and ji.data < v_fim), '[]'),
    'duvidas', coalesce((
      select jsonb_agg(jsonb_build_object('ixc', ji.j, 'candidatos', x.cands) order by ji.data, ji.id)
      from ji join (
        select vs.ixc_apagar_id, jsonb_agg(jm.j || jsonb_build_object('dias', vs.dias) order by vs.dias, jm.data, jm.id) as cands
        from vs join jm on jm.id = vs.lancamento_id group by vs.ixc_apagar_id
      ) x on x.ixc_apagar_id = ji.id
      where ji.data >= v_ini and ji.data < v_fim), '[]'),
    'so_ixc', coalesce((
      select jsonb_agg(ji.j order by ji.data, ji.id) from ji
      where ji.data >= v_ini and ji.data < v_fim
        and not exists (select 1 from vc where vc.ixc_apagar_id = ji.id)
        and not exists (select 1 from vs where vs.ixc_apagar_id = ji.id)), '[]'),
    -- só no IXC, mas com um título do MoviOne de mesmo nome e valor não muito longe (a
    -- equipe diz se é a mesma conta). Função em ixc-pagar-envio.sql
    'parecidos', coalesce((
      select jsonb_agg(jsonb_build_object('ixc', p.ixc_id, 'mov', jm.j || jsonb_build_object('dias', p.dias))
                              order by p.ixc_id, public.ixc_pagar_parecido_ordem(jm.data, ji.data, p.nota, jm.valor, ji.valor), p.lanc_id)
      from public.ixc_pagar_parecidos(v_desde, coalesce((select array_agg(m.id) from m where m.data >= v_ini - 15 and m.data < v_fim + 15), '{}'::bigint[])) p
      join jm on jm.id = p.lanc_id
      join ji on ji.id = p.ixc_id
      where ji.data >= v_ini and ji.data < v_fim
        and least(ji.valor, jm.valor) >= greatest(ji.valor, jm.valor) * 0.5
        and not exists (select 1 from vs where vs.ixc_apagar_id = ji.id)), '[]'),
    'so_mov', coalesce((
      select jsonb_agg(jm.j order by jm.data, jm.id) from jm
      where jm.data >= v_ini and jm.data < v_fim
        and not exists (select 1 from vc where vc.lancamento_id = jm.id)
        and not exists (select 1 from vs where vs.lancamento_id = jm.id)), '[]'),
    'depara_plano', coalesce((select jsonb_agg(to_jsonb(dp) order by dp.titulos desc, dp.plano) from dp), '[]'),
    'depara_contas', coalesce((select jsonb_agg(to_jsonb(dc) order by dc.titulos desc, dc.banco_id) from dc), '[]'),
    'ixc_contas_contabeis', coalesce((select jsonb_agg(jsonb_build_object('id', pc.id, 'nome', pc.descricao, 'grupo', pc.grupo,
                              'ativo', pc.ativo) order by pc.grupo_codigo, pc.descricao) from ixc_plano_contas pc), '[]'),
    'ixc_fornecedores', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'nome', coalesce(nullif(f.fantasia, ''), f.razao),
                              'ativo', f.ativo, 'conta', f.ixc_conta_id) order by coalesce(nullif(f.fantasia, ''), f.razao)) from ixc_fornecedores f), '[]'),
    'ixc_contas_pagamento', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.descricao, 'ativo', c.ativo,
                              'tipo', c.tipo_conta, 'titulos', (select count(*) from i where i.ixc_contas_id = c.id))
                              order by c.descricao) from ixc_contas_bancarias c), '[]')
  ) into v_out;
  return v_out;
end $$;

-- ---------- decisões da equipe ----------
-- confirmar: o título do IXC fica com estes títulos do MoviOne (um = par; vários = grupo)
-- recusar:   "não é nenhum destes" (ou só os informados, inclusive o parecido de outro
--            valor, ixc_pagar_parecidos em ixc-pagar-envio.sql): o par não é mais sugerido
-- desfazer:  tira o vínculo; o par não volta sozinho na próxima conciliação
-- Nada é apagado: o par recusado fica gravado como recusado.
create or replace function public.ixc_pagar_decidir(p_ixc_apagar_id bigint, p_lancamentos bigint[] default null, p_decisao text default 'confirmar')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_quem text;
  v_ocupado bigint;
  v_desde date := coalesce((select pagar_desde from ixc_sync_config where id = 1), date '2026-01-01');
begin
  if not public.ixc_pagar_pode_editar() then
    raise exception 'Seu usuário não pode alterar o contas a pagar' using errcode = '42501';
  end if;
  if not exists (select 1 from ixc_apagar where id = p_ixc_apagar_id) then
    raise exception 'Título do IXC não encontrado';
  end if;
  select coalesce(nullif(p.nome, ''), p.email) into v_quem from perfis p where p.id = auth.uid();
  v_quem := coalesce(v_quem, 'servidor');

  if p_decisao = 'confirmar' then
    if coalesce(array_length(p_lancamentos, 1), 0) = 0 then
      raise exception 'Escolha o título do MoviOne';
    end if;
    if exists (select 1 from unnest(p_lancamentos) x(id) where not exists (
                 select 1 from lancamentos l where l.id = x.id and l.tipo = 'pagar' and not l.deletado and l.parcial_de is null)) then
      raise exception 'Título do MoviOne inválido (a baixa parcial não é título)';
    end if;
    select v.lancamento_id into v_ocupado from ixc_apagar_vinculos v
     where v.lancamento_id = any (p_lancamentos) and v.situacao = 'confirmado' and v.ixc_apagar_id <> p_ixc_apagar_id
     limit 1;
    if v_ocupado is not null then
      raise exception 'O título #% do MoviOne já está vinculado a outro título do IXC: desfaça aquele antes', v_ocupado;
    end if;
    update ixc_apagar_vinculos set situacao = 'recusado', decidido_em = now(), decidido_por = v_quem
     where ixc_apagar_id = p_ixc_apagar_id and situacao = 'confirmado' and not (lancamento_id = any (p_lancamentos));
    insert into ixc_apagar_vinculos (ixc_apagar_id, lancamento_id, tipo, situacao, regra, decidido_em, decidido_por)
      select p_ixc_apagar_id, x.id, case when array_length(p_lancamentos, 1) > 1 then 'grupo' else 'par' end,
             'confirmado', 'manual', now(), v_quem
      from unnest(p_lancamentos) x(id)
    on conflict (ixc_apagar_id, lancamento_id) do update
      set situacao = 'confirmado', tipo = excluded.tipo, regra = 'manual', decidido_em = now(), decidido_por = v_quem;
  elsif p_decisao = 'recusar' then
    -- o parecido (mesmo nome, outro valor) só é recusado quando a tela diz qual título é
    insert into ixc_apagar_vinculos (ixc_apagar_id, lancamento_id, tipo, situacao, regra, decidido_em, decidido_por)
      select p_ixc_apagar_id, x.lanc_id, 'par', 'recusado', 'manual', now(), v_quem
      from (
        select c.lanc_id from public.ixc_pagar_candidatos(v_desde) c
        where c.ixc_id = p_ixc_apagar_id and (p_lancamentos is null or c.lanc_id = any (p_lancamentos))
        union
        select p.lanc_id from public.ixc_pagar_parecidos(v_desde, coalesce(p_lancamentos, '{}'::bigint[])) p
        where p.ixc_id = p_ixc_apagar_id
      ) x
    on conflict (ixc_apagar_id, lancamento_id) do update
      set situacao = 'recusado', regra = 'manual', decidido_em = now(), decidido_por = v_quem
      where ixc_apagar_vinculos.situacao <> 'confirmado';
  elsif p_decisao = 'nao_repetida' then
    -- a fila perguntou se a equipe digitou de novo no IXC uma conta que o MoviOne criou: não é
    insert into ixc_apagar_vinculos (ixc_apagar_id, lancamento_id, tipo, situacao, regra, decidido_em, decidido_por)
      select p_ixc_apagar_id, l.id, 'par', 'recusado', 'não é repetida', now(), v_quem
      from lancamentos l where l.id = any (p_lancamentos) and l.tipo = 'pagar' and l.parcial_de is null
    on conflict (ixc_apagar_id, lancamento_id) do nothing;
  elsif p_decisao = 'desfazer' then
    update ixc_apagar_vinculos set situacao = 'recusado', decidido_em = now(), decidido_por = v_quem
     where ixc_apagar_id = p_ixc_apagar_id and situacao = 'confirmado'
       and (p_lancamentos is null or lancamento_id = any (p_lancamentos));
  else
    raise exception 'Decisão inválida';
  end if;
  return public.ixc_pagar_conciliar();
end $$;

-- ---------- de-para confirmado pela equipe ----------
-- p_tipo 'plano': p_chave = plano do MoviOne; p_ixc_conta = conta contábil; p_ixc_fornecedor = fornecedor padrão
-- p_tipo 'conta': p_chave = bancos.id do MoviOne; p_ixc_conta = conta de pagamento do IXC
-- Sem conta e sem fornecedor: a linha fica vazia (volta a valer só a sugestão).
create or replace function public.ixc_pagar_depara(p_tipo text, p_chave text, p_ixc_conta bigint default null,
                                                   p_ixc_fornecedor bigint default null, p_varios boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_quem text;
  v_chave text := btrim(coalesce(p_chave, ''));
begin
  if not public.ixc_pagar_pode_editar() then
    raise exception 'Seu usuário não pode alterar o contas a pagar' using errcode = '42501';
  end if;
  select coalesce(nullif(p.nome, ''), p.email) into v_quem from perfis p where p.id = auth.uid();
  v_quem := coalesce(v_quem, 'servidor');
  if v_chave = '' or length(v_chave) > 150 then raise exception 'Plano ou banco inválido'; end if;

  if p_tipo = 'plano' then
    if p_ixc_conta is not null and not exists (select 1 from ixc_plano_contas where id = p_ixc_conta) then
      raise exception 'Conta contábil do IXC não encontrada';
    end if;
    if p_ixc_fornecedor is not null and not exists (select 1 from ixc_fornecedores where id = p_ixc_fornecedor) then
      raise exception 'Fornecedor do IXC não encontrado';
    end if;
    insert into ixc_depara_plano (plano, ixc_conta_id, ixc_fornecedor_id, varios_fornecedores, atualizado_em, atualizado_por)
    values (v_chave, p_ixc_conta, p_ixc_fornecedor, coalesce(p_varios, false), now(), v_quem)
    on conflict (plano) do update set ixc_conta_id = excluded.ixc_conta_id, ixc_fornecedor_id = excluded.ixc_fornecedor_id,
      varios_fornecedores = excluded.varios_fornecedores, atualizado_em = now(), atualizado_por = v_quem;
  elsif p_tipo = 'conta' then
    if v_chave !~ '^\d{1,18}$' or not exists (select 1 from bancos where id = v_chave::bigint) then
      raise exception 'Banco do MoviOne não encontrado';
    end if;
    if p_ixc_conta is not null and not exists (select 1 from ixc_contas_bancarias where id = p_ixc_conta) then
      raise exception 'Conta de pagamento do IXC não encontrada';
    end if;
    insert into ixc_depara_contas (banco_id, ixc_contas_id, atualizado_em, atualizado_por)
    values (v_chave::bigint, p_ixc_conta, now(), v_quem)
    on conflict (banco_id) do update set ixc_contas_id = excluded.ixc_contas_id, atualizado_em = now(), atualizado_por = v_quem;
  else
    raise exception 'Tipo inválido';
  end if;
  return jsonb_build_object('ok', true);
end $$;
