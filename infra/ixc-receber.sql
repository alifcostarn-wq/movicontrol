-- ============================================================================
-- CONTAS A RECEBER: IXC → MoviOne (o IXC manda, o MoviOne só recebe)
-- ----------------------------------------------------------------------------
-- O servidor (api/_ixc_receber.js, ação "receber" de api/ixc-sync.js) lê do IXC
-- os títulos (fn_areceber), os recebimentos (fn_areceber_baixas) e a tarifa que
-- o IXC lança sozinho a cada boleto (fn_movim_finan da conta do gateway) e
-- entrega tudo de uma vez a ixc_receber_gravar, que só grava o que mudou.
--
--  * ixc_areceber, ixc_areceber_baixas, ixc_areceber_tarifas: o espelho. Só
--    códigos, datas e valores: o nome do cliente vem do cadastro (clientes) na
--    hora de mostrar. Observação, linha digitável, PIX e histórico ficam no IXC;
--  * ixc_receber_bancos: conta do IXC → banco do MoviOne;
--  * ixc_receber_planos: conta contábil do IXC → plano de contas do MoviOne.
--
-- Só aditivo. Nenhuma tabela daqui tem política: a tela lê pelas funções, que
-- conferem quem chama, e só o servidor (service role) grava.
-- ============================================================================

-- ---------- o espelho ----------
create table if not exists public.ixc_areceber (
  id bigint primary key,                          -- fn_areceber.id
  status text not null,                           -- A aberto, P recebido em parte, R recebido, C cancelado
  ixc_cliente_id text,                            -- clientes.ixc_id
  ixc_contrato_id text,
  ixc_avulso_id text,                             -- contrato avulso (cobrança fora da mensalidade)
  ixc_conta_id bigint,                            -- conta contábil (planejamento analítico)
  ixc_carteira_id bigint,
  emissao date,
  vencimento date,
  valor numeric(14,2) not null default 0,
  aberto numeric(14,2) not null default 0,
  recebido numeric(14,2) not null default 0,
  cancelado numeric(14,2) not null default 0,
  pago_em date,
  baixado_em date,
  creditado_em date,
  cancelado_em date,
  banco_ixc bigint,                               -- contas.id do IXC onde entrou
  tipo_recebimento text,                          -- Pix, Gateway, Boleto...
  forma text,                                     -- M baixa manual, R retorno automático
  parcela text,
  proporcional boolean not null default false,
  renegociado boolean not null default false,
  estornado boolean not null default false,
  mudou_no_ixc timestamp,                         -- hora do servidor do IXC (Fortaleza)
  removido boolean not null default false,        -- não existe mais no IXC
  criado_em timestamptz not null default now(),
  mudou_em timestamptz not null default now()
);
create index if not exists ixc_areceber_venc_idx on public.ixc_areceber (vencimento);
create index if not exists ixc_areceber_aberto_idx on public.ixc_areceber (vencimento) where status in ('A','P') and not removido;
comment on table public.ixc_areceber is 'Espelho dos títulos a receber do IXC (fn_areceber), só leitura. Gravado por api/_ixc_receber.js.';

create table if not exists public.ixc_areceber_baixas (
  id bigint primary key,                          -- fn_movim_finan.id
  titulo_id bigint not null,                      -- ixc_areceber.id
  dia date not null,
  banco_ixc bigint,                               -- contas.id do IXC onde entrou
  valor numeric(14,2) not null default 0,         -- o que entrou (principal + acréscimo - desconto)
  principal numeric(14,2) not null default 0,
  acrescimo numeric(14,2) not null default 0,     -- juros e multa
  desconto numeric(14,2) not null default 0,
  tipo_recebimento text,
  removido boolean not null default false,        -- a baixa foi desfeita no IXC
  criado_em timestamptz not null default now(),
  mudou_em timestamptz not null default now()
);
create index if not exists ixc_areceber_baixas_dia_idx on public.ixc_areceber_baixas (dia);
create index if not exists ixc_areceber_baixas_titulo_idx on public.ixc_areceber_baixas (titulo_id);
comment on table public.ixc_areceber_baixas is 'Espelho dos recebimentos do IXC (fn_areceber_baixas), só leitura. Gravado por api/_ixc_receber.js.';

create table if not exists public.ixc_areceber_tarifas (
  id bigint primary key,                          -- fn_movim_finan.id
  dia date not null,
  banco_ixc bigint not null,                      -- contas.id do IXC (o gateway)
  valor numeric(14,2) not null default 0,
  removido boolean not null default false,
  criado_em timestamptz not null default now(),
  mudou_em timestamptz not null default now()
);
create index if not exists ixc_areceber_tarifas_dia_idx on public.ixc_areceber_tarifas (dia);
comment on table public.ixc_areceber_tarifas is 'Tarifa de boleto que o IXC lança sozinho na conta do gateway, só leitura. Gravado por api/_ixc_receber.js.';

-- ---------- de-para ----------
create table if not exists public.ixc_receber_bancos (
  ixc_contas_id bigint primary key,               -- contas.id do IXC
  banco_id bigint not null references public.bancos (id),
  criado_em timestamptz not null default now()
);
comment on table public.ixc_receber_bancos is 'Conta do IXC onde o recebimento entra → banco do MoviOne.';
insert into public.ixc_receber_bancos (ixc_contas_id, banco_id)
select v.ixc, b.id
  from (values (22, 'Lytex'), (19, 'ModoBank'), (18, 'Itaú'), (8, 'Caixa Diario (Dinheiro)'), (7, 'Caixa Diario (Dinheiro)')) v (ixc, nome)
  join public.bancos b on b.nome = v.nome
on conflict (ixc_contas_id) do nothing;

create table if not exists public.ixc_receber_planos (
  ixc_conta_id bigint primary key,                -- planejamento_analitico.id do IXC
  descricao text,                                 -- nome da conta contábil no IXC
  plano text,                                     -- plano do MoviOne (nulo = Mensalidade de Internet)
  mudou_em timestamptz not null default now()
);
comment on table public.ixc_receber_planos is 'Conta contábil do IXC (receita) → plano de contas do MoviOne.';

alter table public.ixc_areceber enable row level security;
alter table public.ixc_areceber_baixas enable row level security;
alter table public.ixc_areceber_tarifas enable row level security;
alter table public.ixc_receber_bancos enable row level security;
alter table public.ixc_receber_planos enable row level security;
revoke all on public.ixc_areceber, public.ixc_areceber_baixas, public.ixc_areceber_tarifas,
  public.ixc_receber_bancos, public.ixc_receber_planos from anon, authenticated;

-- ---------- configuração da leitura ----------
alter table public.ixc_sync_config
  add column if not exists receber_modo text not null default 'desligado',
  add column if not exists receber_desde date not null default date '2026-01-01',      -- espelho: títulos e baixas desde
  add column if not exists receber_marco text,                                         -- última alteração já lida (hora do IXC)
  add column if not exists receber_em timestamptz,                                     -- última leitura boa
  add column if not exists receber_completo_em timestamptz,                            -- última leitura inteira
  add column if not exists receber_rodando_desde timestamptz,
  add column if not exists receber_resultado jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ixc_sync_config_receber_modo_ck') then
    alter table public.ixc_sync_config add constraint ixc_sync_config_receber_modo_ck
      check (receber_modo in ('desligado', 'previa', 'ativo'));
  end if;
end $$;

-- ---------- quem chama ----------
create or replace function public.ixc_receber_do_servidor()
returns boolean language sql stable set search_path = public as $$
  select coalesce(auth.role(), '') = 'service_role' or session_user in ('postgres', 'supabase_admin')
$$;

/* Grava uma leitura do IXC. `p`:
     titulos, baixas, tarifas   linhas lidas (nomes curtos, ver o servidor)
     baixas_desde/baixas_tudo   a leitura das baixas veio inteira desde esse dia:
                                a que não veio foi desfeita no IXC
     titulos_desde/titulos_vistos  leitura inteira dos títulos com vencimento
                                desde esse dia: o que não veio não existe mais
     removidos                  títulos procurados um a um e não achados
   Só grava a linha que mudou. Uma leitura que faria sumir gente demais de uma
   vez (IXC que respondeu pela metade) não apaga nada e volta em "suspeita". */
create or replace function public.ixc_receber_gravar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_em timestamptz := now();
  v_res jsonb := '{}'::jsonb;
  v_novos int; v_mudados int; v_some int; v_havia int; v_dia date;
begin
  if not public.ixc_receber_do_servidor() then
    raise exception 'Só o servidor grava a leitura do IXC' using errcode = '42501';
  end if;

  -- títulos
  if jsonb_typeof(p->'titulos') = 'array' then
    with x as (
      select distinct on (t.id) t.*
        from jsonb_to_recordset(p->'titulos') as t(id bigint, status text, cliente text, contrato text, avulso text,
          conta bigint, carteira bigint, emissao date, vencimento date, valor numeric, aberto numeric, recebido numeric,
          cancelado numeric, pago_em date, baixado_em date, creditado_em date, cancelado_em date, banco bigint,
          tipo text, forma text, parcela text, proporcional boolean, renegociado boolean, estornado boolean, mudou timestamp)
       where t.id is not null and t.status is not null
       order by t.id, t.mudou desc nulls last
    ), g as (
      insert into ixc_areceber as a (id, status, ixc_cliente_id, ixc_contrato_id, ixc_avulso_id, ixc_conta_id, ixc_carteira_id,
          emissao, vencimento, valor, aberto, recebido, cancelado, pago_em, baixado_em, creditado_em, cancelado_em, banco_ixc,
          tipo_recebimento, forma, parcela, proporcional, renegociado, estornado, mudou_no_ixc, removido, mudou_em)
      select x.id, x.status, x.cliente, x.contrato, x.avulso, x.conta, x.carteira, x.emissao, x.vencimento,
             coalesce(x.valor, 0), coalesce(x.aberto, 0), coalesce(x.recebido, 0), coalesce(x.cancelado, 0),
             x.pago_em, x.baixado_em, x.creditado_em, x.cancelado_em, x.banco, x.tipo, x.forma, x.parcela,
             coalesce(x.proporcional, false), coalesce(x.renegociado, false), coalesce(x.estornado, false), x.mudou, false, v_em
        from x
      on conflict (id) do update set
          status = excluded.status, ixc_cliente_id = excluded.ixc_cliente_id, ixc_contrato_id = excluded.ixc_contrato_id,
          ixc_avulso_id = excluded.ixc_avulso_id, ixc_conta_id = excluded.ixc_conta_id, ixc_carteira_id = excluded.ixc_carteira_id,
          emissao = excluded.emissao, vencimento = excluded.vencimento, valor = excluded.valor, aberto = excluded.aberto,
          recebido = excluded.recebido, cancelado = excluded.cancelado, pago_em = excluded.pago_em, baixado_em = excluded.baixado_em,
          creditado_em = excluded.creditado_em, cancelado_em = excluded.cancelado_em, banco_ixc = excluded.banco_ixc,
          tipo_recebimento = excluded.tipo_recebimento, forma = excluded.forma, parcela = excluded.parcela,
          proporcional = excluded.proporcional, renegociado = excluded.renegociado, estornado = excluded.estornado,
          mudou_no_ixc = excluded.mudou_no_ixc, removido = false, mudou_em = excluded.mudou_em
        where a.removido or (a.status, a.ixc_cliente_id, a.ixc_contrato_id, a.ixc_avulso_id, a.ixc_conta_id, a.ixc_carteira_id,
            a.emissao, a.vencimento, a.valor, a.aberto, a.recebido, a.cancelado, a.pago_em, a.baixado_em, a.creditado_em,
            a.cancelado_em, a.banco_ixc, a.tipo_recebimento, a.forma, a.parcela, a.proporcional, a.renegociado, a.estornado, a.mudou_no_ixc)
          is distinct from (excluded.status, excluded.ixc_cliente_id, excluded.ixc_contrato_id, excluded.ixc_avulso_id,
            excluded.ixc_conta_id, excluded.ixc_carteira_id, excluded.emissao, excluded.vencimento, excluded.valor, excluded.aberto,
            excluded.recebido, excluded.cancelado, excluded.pago_em, excluded.baixado_em, excluded.creditado_em, excluded.cancelado_em,
            excluded.banco_ixc, excluded.tipo_recebimento, excluded.forma, excluded.parcela, excluded.proporcional, excluded.renegociado,
            excluded.estornado, excluded.mudou_no_ixc)
      returning (a.xmax = 0) as novo)
    select count(*) filter (where novo), count(*) filter (where not novo) into v_novos, v_mudados from g;
    v_res := v_res || jsonb_build_object('titulos', jsonb_build_object('lidos', jsonb_array_length(p->'titulos'), 'novos', v_novos, 'mudados', v_mudados));
  end if;

  -- títulos que não existem mais (leitura inteira do período)
  if p ? 'titulos_vistos' and p ? 'titulos_desde' then
    v_dia := (p->>'titulos_desde')::date;
    select count(*), count(*) filter (where not exists (select 1 from jsonb_array_elements_text(p->'titulos_vistos') v(id) where v.id::bigint = a.id))
      into v_havia, v_some from ixc_areceber a where not a.removido and a.vencimento >= v_dia;
    if v_some > greatest(20, v_havia / 10) then
      v_res := v_res || jsonb_build_object('suspeita', format('%s de %s títulos sumiriam de uma vez', v_some, v_havia));
    elsif v_some > 0 then
      update ixc_areceber a set removido = true, mudou_em = v_em
       where not a.removido and a.vencimento >= v_dia
         and not exists (select 1 from jsonb_array_elements_text(p->'titulos_vistos') v(id) where v.id::bigint = a.id);
    end if;
    v_res := v_res || jsonb_build_object('titulos_removidos', case when v_res ? 'suspeita' then 0 else v_some end);
  end if;
  if jsonb_typeof(p->'removidos') = 'array' and jsonb_array_length(p->'removidos') > 0 then
    -- o que nem estava no espelho entra já como removido, para não ser procurado de novo toda rodada
    insert into ixc_areceber as a (id, status, removido, mudou_em)
    select distinct v.id::bigint, 'C', true, v_em from jsonb_array_elements_text(p->'removidos') v(id)
    on conflict (id) do update set removido = true, mudou_em = excluded.mudou_em where not a.removido;
  end if;

  -- recebimentos
  if jsonb_typeof(p->'baixas') = 'array' then
    with x as (
      select distinct on (t.id) t.*
        from jsonb_to_recordset(p->'baixas') as t(id bigint, titulo bigint, dia date, banco bigint, valor numeric,
          principal numeric, acrescimo numeric, desconto numeric, tipo text)
       where t.id is not null and t.titulo is not null and t.dia is not null
       order by t.id
    ), g as (
      insert into ixc_areceber_baixas as a (id, titulo_id, dia, banco_ixc, valor, principal, acrescimo, desconto, tipo_recebimento, removido, mudou_em)
      select x.id, x.titulo, x.dia, x.banco, coalesce(x.valor, 0), coalesce(x.principal, 0), coalesce(x.acrescimo, 0),
             coalesce(x.desconto, 0), x.tipo, false, v_em from x
      on conflict (id) do update set titulo_id = excluded.titulo_id, dia = excluded.dia, banco_ixc = excluded.banco_ixc,
          valor = excluded.valor, principal = excluded.principal, acrescimo = excluded.acrescimo, desconto = excluded.desconto,
          tipo_recebimento = excluded.tipo_recebimento, removido = false, mudou_em = excluded.mudou_em
        where a.removido or (a.titulo_id, a.dia, a.banco_ixc, a.valor, a.principal, a.acrescimo, a.desconto, a.tipo_recebimento)
          is distinct from (excluded.titulo_id, excluded.dia, excluded.banco_ixc, excluded.valor, excluded.principal,
            excluded.acrescimo, excluded.desconto, excluded.tipo_recebimento)
      returning (a.xmax = 0) as novo)
    select count(*) filter (where novo), count(*) filter (where not novo) into v_novos, v_mudados from g;
    v_some := 0;
    if coalesce((p->>'baixas_tudo')::boolean, false) and p ? 'baixas_desde' then
      v_dia := (p->>'baixas_desde')::date;
      select count(*), count(*) filter (where not exists (select 1 from jsonb_to_recordset(p->'baixas') as t(id bigint) where t.id = a.id))
        into v_havia, v_some from ixc_areceber_baixas a where not a.removido and a.dia >= v_dia;
      if v_some > greatest(10, v_havia / 10) then
        v_res := v_res || jsonb_build_object('suspeita', format('%s de %s recebimentos sumiriam de uma vez', v_some, v_havia));
        v_some := 0;
      elsif v_some > 0 then
        update ixc_areceber_baixas a set removido = true, mudou_em = v_em
         where not a.removido and a.dia >= v_dia
           and not exists (select 1 from jsonb_to_recordset(p->'baixas') as t(id bigint) where t.id = a.id);
      end if;
    end if;
    v_res := v_res || jsonb_build_object('baixas', jsonb_build_object('lidas', jsonb_array_length(p->'baixas'), 'novas', v_novos, 'mudadas', v_mudados, 'desfeitas', v_some));
  end if;

  -- tarifas do gateway
  if jsonb_typeof(p->'tarifas') = 'array' then
    with x as (
      select distinct on (t.id) t.* from jsonb_to_recordset(p->'tarifas') as t(id bigint, dia date, banco bigint, valor numeric)
       where t.id is not null and t.dia is not null and t.banco is not null order by t.id
    ), g as (
      insert into ixc_areceber_tarifas as a (id, dia, banco_ixc, valor, removido, mudou_em)
      select x.id, x.dia, x.banco, coalesce(x.valor, 0), false, v_em from x
      on conflict (id) do update set dia = excluded.dia, banco_ixc = excluded.banco_ixc, valor = excluded.valor, removido = false, mudou_em = excluded.mudou_em
        where a.removido or (a.dia, a.banco_ixc, a.valor) is distinct from (excluded.dia, excluded.banco_ixc, excluded.valor)
      returning (a.xmax = 0) as novo)
    select count(*) filter (where novo), count(*) filter (where not novo) into v_novos, v_mudados from g;
    v_some := 0;
    if p ? 'tarifas_desde' then
      v_dia := (p->>'tarifas_desde')::date;
      select count(*), count(*) filter (where not exists (select 1 from jsonb_to_recordset(p->'tarifas') as t(id bigint) where t.id = a.id))
        into v_havia, v_some from ixc_areceber_tarifas a where not a.removido and a.dia >= v_dia;
      if v_some > greatest(5, v_havia / 5) then
        v_res := v_res || jsonb_build_object('suspeita', format('%s de %s tarifas sumiriam de uma vez', v_some, v_havia));
        v_some := 0;
      elsif v_some > 0 then
        update ixc_areceber_tarifas a set removido = true, mudou_em = v_em
         where not a.removido and a.dia >= v_dia
           and not exists (select 1 from jsonb_to_recordset(p->'tarifas') as t(id bigint) where t.id = a.id);
      end if;
    end if;
    v_res := v_res || jsonb_build_object('tarifas', jsonb_build_object('lidas', jsonb_array_length(p->'tarifas'), 'novas', v_novos, 'mudadas', v_mudados, 'desfeitas', v_some));
  end if;

  -- nomes das contas contábeis de receita
  if jsonb_typeof(p->'contas') = 'array' then
    insert into ixc_receber_planos as a (ixc_conta_id, descricao)
    select t.id, left(t.nome, 120) from jsonb_to_recordset(p->'contas') as t(id bigint, nome text) where t.id is not null
    on conflict (ixc_conta_id) do update set descricao = excluded.descricao, mudou_em = v_em
      where a.descricao is distinct from excluded.descricao;
  end if;

  -- o que o servidor ainda precisa buscar: título citado numa baixa e fora do espelho,
  -- e conta contábil sem nome
  v_res := v_res || jsonb_build_object(
    'faltam_titulos', coalesce((select jsonb_agg(z.titulo_id) from (
        select distinct b.titulo_id from ixc_areceber_baixas b
         where not b.removido and not exists (select 1 from ixc_areceber t where t.id = b.titulo_id) order by 1 limit 200) z), '[]'::jsonb),
    'faltam_contas', coalesce((select jsonb_agg(z.ixc_conta_id) from (
        select distinct t.ixc_conta_id from ixc_areceber t
         where t.ixc_conta_id is not null and not exists (select 1 from ixc_receber_planos n where n.ixc_conta_id = t.ixc_conta_id and n.descricao is not null)
         order by 1 limit 30) z), '[]'::jsonb));
  return v_res;
end $$;
revoke all on function public.ixc_receber_gravar(jsonb) from public, anon, authenticated;
grant execute on function public.ixc_receber_gravar(jsonb) to service_role;
revoke all on function public.ixc_receber_do_servidor() from public, anon, authenticated;
grant execute on function public.ixc_receber_do_servidor() to service_role;
