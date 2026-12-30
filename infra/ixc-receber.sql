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
  ixc_saida_id text,                              -- a venda que originou o título (vd_saida)
  item_ixc bigint,                                -- produto dessa venda, só das cobranças avulsas (0 = sem item)
  removido boolean not null default false,        -- não existe mais no IXC
  criado_em timestamptz not null default now(),
  mudou_em timestamptz not null default now()
);
alter table public.ixc_areceber add column if not exists ixc_saida_id text, add column if not exists item_ixc bigint;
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
     itens                      o que foi vendido em cada cobrança avulsa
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
          tipo text, forma text, parcela text, proporcional boolean, renegociado boolean, estornado boolean, mudou timestamp, saida text)
       where t.id is not null and t.status is not null
       order by t.id, t.mudou desc nulls last
    ), g as (
      insert into ixc_areceber as a (id, status, ixc_cliente_id, ixc_contrato_id, ixc_avulso_id, ixc_conta_id, ixc_carteira_id,
          emissao, vencimento, valor, aberto, recebido, cancelado, pago_em, baixado_em, creditado_em, cancelado_em, banco_ixc,
          tipo_recebimento, forma, parcela, proporcional, renegociado, estornado, mudou_no_ixc, ixc_saida_id, removido, mudou_em)
      select x.id, x.status, x.cliente, x.contrato, x.avulso, x.conta, x.carteira, x.emissao, x.vencimento,
             coalesce(x.valor, 0), coalesce(x.aberto, 0), coalesce(x.recebido, 0), coalesce(x.cancelado, 0),
             x.pago_em, x.baixado_em, x.creditado_em, x.cancelado_em, x.banco, x.tipo, x.forma, x.parcela,
             coalesce(x.proporcional, false), coalesce(x.renegociado, false), coalesce(x.estornado, false), x.mudou, x.saida, false, v_em
        from x
      on conflict (id) do update set
          status = excluded.status, ixc_cliente_id = excluded.ixc_cliente_id, ixc_contrato_id = excluded.ixc_contrato_id,
          ixc_avulso_id = excluded.ixc_avulso_id, ixc_conta_id = excluded.ixc_conta_id, ixc_carteira_id = excluded.ixc_carteira_id,
          emissao = excluded.emissao, vencimento = excluded.vencimento, valor = excluded.valor, aberto = excluded.aberto,
          recebido = excluded.recebido, cancelado = excluded.cancelado, pago_em = excluded.pago_em, baixado_em = excluded.baixado_em,
          creditado_em = excluded.creditado_em, cancelado_em = excluded.cancelado_em, banco_ixc = excluded.banco_ixc,
          tipo_recebimento = excluded.tipo_recebimento, forma = excluded.forma, parcela = excluded.parcela,
          proporcional = excluded.proporcional, renegociado = excluded.renegociado, estornado = excluded.estornado,
          mudou_no_ixc = excluded.mudou_no_ixc, ixc_saida_id = excluded.ixc_saida_id,
          item_ixc = case when a.ixc_saida_id is not distinct from excluded.ixc_saida_id then a.item_ixc end,
          removido = false, mudou_em = excluded.mudou_em
        where a.removido or (a.status, a.ixc_cliente_id, a.ixc_contrato_id, a.ixc_avulso_id, a.ixc_conta_id, a.ixc_carteira_id,
            a.emissao, a.vencimento, a.valor, a.aberto, a.recebido, a.cancelado, a.pago_em, a.baixado_em, a.creditado_em,
            a.cancelado_em, a.banco_ixc, a.tipo_recebimento, a.forma, a.parcela, a.proporcional, a.renegociado, a.estornado, a.mudou_no_ixc, a.ixc_saida_id)
          is distinct from (excluded.status, excluded.ixc_cliente_id, excluded.ixc_contrato_id, excluded.ixc_avulso_id,
            excluded.ixc_conta_id, excluded.ixc_carteira_id, excluded.emissao, excluded.vencimento, excluded.valor, excluded.aberto,
            excluded.recebido, excluded.cancelado, excluded.pago_em, excluded.baixado_em, excluded.creditado_em, excluded.cancelado_em,
            excluded.banco_ixc, excluded.tipo_recebimento, excluded.forma, excluded.parcela, excluded.proporcional, excluded.renegociado,
            excluded.estornado, excluded.mudou_no_ixc, excluded.ixc_saida_id)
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

  -- o que foi vendido em cada cobrança avulsa (0 = a venda não tem item)
  if jsonb_typeof(p->'itens') = 'array' then
    update ixc_areceber a set item_ixc = coalesce(t.item, 0), mudou_em = v_em
      from jsonb_to_recordset(p->'itens') as t(id bigint, item bigint) where a.id = t.id and a.item_ixc is distinct from coalesce(t.item, 0);
  end if;

  -- nomes das contas contábeis de receita
  if jsonb_typeof(p->'contas') = 'array' then
    insert into ixc_receber_planos as a (ixc_conta_id, descricao)
    select t.id, left(t.nome, 120) from jsonb_to_recordset(p->'contas') as t(id bigint, nome text) where t.id is not null
    on conflict (ixc_conta_id) do update set descricao = excluded.descricao, mudou_em = v_em
      where a.descricao is distinct from excluded.descricao;
  end if;

  -- o que o servidor ainda precisa buscar: título citado numa baixa e fora do espelho,
  -- item vendido de cobrança avulsa e conta contábil sem nome
  v_res := v_res || jsonb_build_object(
    'faltam_titulos', coalesce((select jsonb_agg(z.titulo_id) from (
        select distinct b.titulo_id from ixc_areceber_baixas b
         where not b.removido and not exists (select 1 from ixc_areceber t where t.id = b.titulo_id) order by 1 limit 200) z), '[]'::jsonb),
    'faltam_itens', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'saida', z.ixc_saida_id)) from (
        select t.id, t.ixc_saida_id from ixc_areceber t
         where not t.removido and t.item_ixc is null and t.ixc_saida_id is not null and (t.ixc_avulso_id is not null or t.ixc_contrato_id is null)
         order by t.id desc limit 60) z), '[]'::jsonb),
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

-- ============================================================================
-- PARTE 2 · DO IXC PARA O LIVRO DIÁRIO
-- ----------------------------------------------------------------------------
-- Uma linha por banco em cada dia (e por plano de contas), já "Recebida", na
-- tabela lancamentos: Livro Diário, Fluxo de Caixa, saldo dos bancos, Tesouraria
-- e Fechamento de Caixa leem de lá e não mudam. Junto vão a tarifa do dia e o
-- que está em aberto, uma linha por vencimento (a previsão).
--  * Só a partir de receber_diario_desde (nunca antes de 29/12/2026, o dia da virada):
--    o que a equipe digitou até 28/12 fica como está;
--  * só no modo 'ativo'; cada rodada refaz a conta inteira desde o início e
--    grava só a linha que mudou: baixa corrigida ou estornada no IXC se acerta;
--  * dia com o caixa fechado não muda: fica em receber_pendencias, à vista, e
--    entra sozinho se o administrador reabrir o dia;
--  * a linha do IXC (origem = 'ixc') não se edita, não se estorna e não se exclui
--    por aqui: o gatilho abaixo ignora qualquer mudança que não venha da leitura
--    (menos a conferência com o extrato do banco).
-- ============================================================================
alter table public.lancamentos
  add column if not exists origem text,                    -- nulo = lançado no MoviOne; 'ixc' = veio do Contas a Receber do IXC
  add column if not exists origem_chave text,              -- r|dia|banco|plano, t|dia|banco (tarifa), p|vencimento (em aberto), c|vencimento (contratos)
  add column if not exists origem_info jsonb;              -- { clientes, qtd }
create unique index if not exists lancamentos_origem_uq on public.lancamentos (origem_chave) where origem = 'ixc' and not deletado;

alter table public.ixc_sync_config
  add column if not exists receber_diario_desde date not null default date '2026-12-29',
  add column if not exists receber_lancado jsonb,          -- última consolidação
  add column if not exists receber_pendencias jsonb;       -- o que não entrou no Livro Diário, e por quê

alter table public.ixc_sync_config alter column receber_diario_desde set default date '2026-12-29';

/* Desde quando o IXC manda nos recebimentos: virou em 29/12/2026 (antes seria em 01/01/2027).
   O piso fica no código, e não só na configuração: até 28/12 a equipe digitou os recebimentos,
   e uma data anterior contaria os mesmos dias duas vezes. */
create or replace function public.ixc_receber_inicio()
returns date language sql stable security definer set search_path = public as $$
  select greatest(date '2026-12-29', (select c.receber_diario_desde from ixc_sync_config c where c.id = 1))
$$;
revoke all on function public.ixc_receber_inicio() from public, anon, authenticated;

create table if not exists public.ixc_receber_itens (
  ixc_produto_id bigint primary key,                       -- ixc_produtos.id
  plano text not null                                      -- código do plano do MoviOne
);
comment on table public.ixc_receber_itens is 'Item cobrado à parte no IXC → plano de contas do MoviOne (vale por cima da regra geral).';
insert into public.ixc_receber_itens values (20, '3.1.2') on conflict do nothing;   -- "TAXA - COMODATO"
alter table public.ixc_receber_itens enable row level security;
revoke all on public.ixc_receber_itens from anon, authenticated;

-- ---------- quem pode ver (a mesma regra do Contas a Pagar) ----------
create or replace function public.ixc_receber_pode_ler()
returns boolean language sql stable security definer set search_path = public as $$
  select public.ixc_receber_do_servidor()
      or (coalesce(public.meu_perfil(), '') in ('admin', 'operador', 'visualizador') and public.pode_modulo('financeiro'))
$$;
revoke all on function public.ixc_receber_pode_ler() from public, anon;
grant execute on function public.ixc_receber_pode_ler() to authenticated, service_role;

/* Que cobrança é: o item manda (instalação e mudança são "TAXA - COMODATO";
   produto do estoque é venda); depois a conta contábil, se alguém separar por
   ela; o resto é mensalidade. */
create or replace function public.ixc_receber_tipos()
returns table (titulo_id bigint, codigo text) language sql stable security definer set search_path = public as $$
  select t.id, coalesce(i.plano,
           case when p.controla_estoque or p.tipo in ('P', 'O') then '3.1.3'
                when p.descricao ~* 'comodato|taxa|instala|mudan|multa' then '3.1.2' end,
           n.plano, '3.1.1')
    from ixc_areceber t
    left join ixc_receber_itens i on i.ixc_produto_id = t.item_ixc
    left join ixc_produtos p on p.id = t.item_ixc::text and t.item_ixc > 0
    left join ixc_receber_planos n on n.ixc_conta_id = t.ixc_conta_id
$$;
revoke all on function public.ixc_receber_tipos() from public, anon, authenticated;

/* Cada recebimento com o banco do MoviOne e o plano de contas. Mensalidade vencida
   em mês anterior ao do pagamento é 3.1.4, como a equipe já separava. */
create or replace function public.ixc_receber_movimento(p_de date, p_ate date default null)
returns table (baixa_id bigint, titulo_id bigint, dia date, banco_id bigint, sem_banco bigint, valor numeric, cliente text, vencimento date, codigo text)
language sql stable security definer set search_path = public as $$
  select b.id, b.titulo_id, b.dia, k.banco_id, case when k.banco_id is null then coalesce(b.banco_ixc, 0) end, b.valor, t.ixc_cliente_id, t.vencimento,
         case when coalesce(c.codigo, '3.1.1') = '3.1.1' and date_trunc('month', t.vencimento) < date_trunc('month', b.dia) then '3.1.4'
              else coalesce(c.codigo, '3.1.1') end
    from ixc_areceber_baixas b
    left join ixc_areceber t on t.id = b.titulo_id
    left join ixc_receber_tipos() c on c.titulo_id = b.titulo_id
    left join ixc_receber_bancos k on k.ixc_contas_id = b.banco_ixc
   where not b.removido and b.valor <> 0 and b.dia >= p_de and (p_ate is null or b.dia <= p_ate)
$$;
revoke all on function public.ixc_receber_movimento(date, date) from public, anon, authenticated;

-- ---------- a previsão pelos contratos ----------
/* O IXC gera o boleto de um mês só no mês anterior. Para os meses que ainda não têm boleto, cada
   contrato ativo entra com o valor e o dia do último boleto cheio dele. É contrato a contrato e mês
   a mês: apareceu o boleto de verdade (até o proporcional ou o cancelado), a previsão daquele
   contrato naquele mês some. Nunca cria nada com vencimento já passado. */
alter table public.ixc_sync_config
  add column if not exists receber_previsao_de date,       -- o primeiro mês (nulo = desligada)
  add column if not exists receber_previsao_ate date;      -- o último dia

create or replace function public.ixc_receber_previsao(p_hoje date default null)       -- p_hoje: só para os testes
returns table (contrato text, cliente text, dia date, valor numeric)
language sql stable security definer set search_path = public as $$
  with cfg as (
    select x.hoje, greatest(date_trunc('month', c.receber_previsao_de), date_trunc('month', x.hoje))::date as de, c.receber_previsao_ate as ate
      from ixc_sync_config c, (select coalesce(p_hoje, (now() at time zone 'America/Fortaleza')::date) as hoje) x
     where c.id = 1 and c.receber_previsao_de is not null and c.receber_previsao_ate is not null
  ), b as materialized (
    select t.id, t.ixc_contrato_id as contrato, t.ixc_cliente_id as cliente, t.vencimento, t.valor, not t.proporcional and t.status <> 'C' and t.valor > 0 as cheio
      from ixc_areceber t, cfg
     where not t.removido and t.ixc_avulso_id is null and t.vencimento >= cfg.hoje - 100
       and exists (select 1 from clientes_contratos k where k.ixc_id = t.ixc_contrato_id and k.status_contrato = 'A')
  ), tem as (
    select distinct b.contrato, date_trunc('month', b.vencimento)::date as mes from b
  ), u as (
    -- o último boleto cheio. Sem nenhum nos últimos 35 dias nem à frente, o contrato não está sendo cobrado
    select distinct on (b.contrato) b.contrato, b.cliente, b.valor, b.vencimento, extract(day from b.vencimento)::int as d
      from b, cfg where b.cheio and b.vencimento >= cfg.hoje - 35 and b.vencimento < date_trunc('month', cfg.hoje) + interval '3 months'
     order by b.contrato, b.vencimento desc, b.id desc
  ), n as (
    -- o dia combinado: o que cai no fim de semana o IXC passa para segunda, então vale o menor dia dos últimos boletos
    select u.*, o.base, o.boletos from u cross join lateral (
      select min(extract(day from x.vencimento)::int) filter (where extract(day from x.vencimento)::int between u.d - 3 and u.d) as base, count(*) as boletos
        from b x where x.contrato = u.contrato and x.cheio) o
  ), dias as (
    -- quem só tem um boleto segue o dia de quem venceu junto
    select n.vencimento, mode() within group (order by n.base) as base from n where n.boletos > 1 group by n.vencimento
  ), f as (
    select n.contrato, n.cliente, n.valor, case when n.boletos = 1 then coalesce(dias.base, n.base) else n.base end as base from n left join dias on dias.vencimento = n.vencimento
  )
  select f.contrato, f.cliente, q.dia, f.valor
    from cfg cross join f
    cross join lateral (select g::date as mes, (g + interval '1 month')::date - 1 as fim from generate_series(cfg.de, cfg.ate, interval '1 month') g) m
    cross join lateral (select m.mes + least(f.base, extract(day from m.fim)::int) - 1 as cai) z
    cross join lateral (select case when z.cai + z2.empurra > m.fim then z.cai else z.cai + z2.empurra end as dia
                          from (select case extract(isodow from z.cai) when 6 then 2 when 7 then 1 else 0 end::int as empurra) z2) q
   where q.dia between cfg.hoje and cfg.ate
     and not exists (select 1 from tem where tem.contrato = f.contrato and tem.mes = m.mes)
$$;
revoke all on function public.ixc_receber_previsao(date) from public, anon, authenticated;

-- As linhas que o Livro Diário deve ter, de um dia a outro.
create or replace function public.ixc_receber_linhas(p_de date, p_ate date default null)
returns table (chave text, especie text, dia date, banco_id bigint, banco_ixc bigint, codigo text, valor numeric, qtd int, clientes int)
language sql stable security definer set search_path = public as $$
  with m as (select * from ixc_receber_movimento(p_de, p_ate)), f as (
    select x.dia, k.banco_id, case when k.banco_id is null then x.banco_ixc end as sem_banco, sum(x.valor) as valor,
           (select min(u.valor) from ixc_areceber_tarifas u where not u.removido and u.valor > 0 and u.banco_ixc = min(x.banco_ixc) and u.dia between x.dia - 90 and x.dia) as uma
      from ixc_areceber_tarifas x left join ixc_receber_bancos k on k.ixc_contas_id = x.banco_ixc
     where not x.removido and x.valor <> 0 and x.dia >= p_de and (p_ate is null or x.dia <= p_ate)
     group by x.dia, k.banco_id, 3
  )
  select 'r|' || m.dia || '|' || coalesce(m.banco_id::text, 'ixc' || m.sem_banco) || '|' || m.codigo, 'recebido', m.dia, m.banco_id, m.sem_banco,
         m.codigo, sum(m.valor), count(*)::int, count(distinct m.cliente)::int
    from m group by m.dia, m.banco_id, m.sem_banco, m.codigo having sum(m.valor) <> 0
  union all
  select 't|' || f.dia || '|' || coalesce(f.banco_id::text, 'ixc' || f.sem_banco), 'tarifa', f.dia, f.banco_id, f.sem_banco, '4.1.2', f.valor,
         case when mod(f.valor, f.uma) = 0 then (f.valor / f.uma)::int end, null
    from f
  union all
  select 'p|' || t.vencimento, 'previsto', t.vencimento, null, null, '3.1.1', sum(t.aberto), count(*)::int, count(distinct t.ixc_cliente_id)::int
    from ixc_areceber t
   where not t.removido and t.status in ('A', 'P') and t.aberto > 0 and t.vencimento >= p_de and (p_ate is null or t.vencimento <= p_ate)
   group by t.vencimento
  union all
  select 'c|' || v.dia, 'projetado', v.dia, null, null, '3.1.1', sum(v.valor), count(*)::int, count(distinct v.cliente)::int
    from ixc_receber_previsao() v where v.dia >= p_de and (p_ate is null or v.dia <= p_ate) group by v.dia
$$;
revoke all on function public.ixc_receber_linhas(date, date) from public, anon, authenticated;

-- "3.1.4" → "3.1.4 Mensalidade Meses Anterior", com o nome que estiver no plano de contas
create or replace function public.ixc_receber_nome_plano(p_codigo text)
returns text language sql stable security definer set search_path = public as $$
  select p_codigo || ' ' || coalesce(
    (select nullif(btrim(i->>'n'), '') from plano p, jsonb_array_elements(p.dados) g, jsonb_array_elements(g->'itens') i
      where p.id = 1 and btrim(i->>'c') = p_codigo limit 1),
    case p_codigo when '3.1.1' then 'Mensalidade de Internet' when '3.1.2' then 'Taxa Comodato' when '3.1.3' then 'Vendas'
                  when '3.1.4' then 'Mensalidade Meses Anterior' when '4.1.2' then 'Boletos Bancários' else '' end)
$$;
revoke all on function public.ixc_receber_nome_plano(text) from public, anon, authenticated;

-- ---------- grava no Livro Diário ----------
create or replace function public.ixc_receber_lancar()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_modo text; v_de date; r record; v_trava date;
  v_novas int := 0; v_mudadas int := 0; v_sairam int := 0; v_pend jsonb := '[]'::jsonb; v_res jsonb; v_proj jsonb;
begin
  if not public.ixc_receber_do_servidor() then raise exception 'Só o servidor lança os recebimentos do IXC' using errcode = '42501'; end if;
  select c.receber_modo, ixc_receber_inicio() into v_modo, v_de from ixc_sync_config c where c.id = 1 for update;
  if v_modo is distinct from 'ativo' then return jsonb_build_object('pulado', coalesce(v_modo, 'sem configuração')); end if;
  perform set_config('ixc.receber', 'on', true);
  for r in
    with quero as (
      select l.*, case when l.especie = 'tarifa' then 'pagar' else 'receber' end as tipo,
             case l.especie when 'recebido' then 'Recebido' when 'tarifa' then 'Pago' else 'A Receber' end as status,
             ixc_receber_nome_plano(l.codigo) as plano, b.nome as banco,
             case l.especie when 'recebido' then 'Recebimentos do IXC · ' || l.clientes || case when l.clientes = 1 then ' cliente' else ' clientes' end
                            when 'tarifa' then coalesce('Tarifa de ' || l.qtd || case when l.qtd = 1 then ' boleto' else ' boletos' end, 'Tarifa dos boletos')
                            when 'projetado' then 'Previsão pelos contratos · ' || l.qtd || case when l.qtd = 1 then ' contrato' else ' contratos' end
                            else 'Em aberto no IXC · ' || l.qtd || case when l.qtd = 1 then ' título' else ' títulos' end end as historico
        from ixc_receber_linhas(v_de) l left join bancos b on b.id = l.banco_id
    ), tenho as (
      select * from lancamentos a where a.origem = 'ixc' and not a.deletado
    )
    select q.*, t.id as lanc_id, t.data_efetivacao as t_dia, t.data as t_data, t.conta_id as t_conta, t.origem_chave as t_chave,
           case t.status when 'Recebido' then t.recebido when 'Pago' then t.pago else t.a_receber end as t_valor
      from quero q full join tenho t on t.origem_chave = q.chave
     where t.id is null or q.chave is null
        or (q.valor, q.plano, q.historico, q.banco_id, q.banco) is distinct from
           (case t.status when 'Recebido' then t.recebido when 'Pago' then t.pago else t.a_receber end, t.plano, t.historico, t.conta_id, t.conta)
     order by coalesce(q.dia, t.data), coalesce(q.chave, t.origem_chave)
  loop
    -- conta do IXC sem banco no MoviOne: não entra em conta nenhuma até alguém dizer qual é
    if r.chave is not null and r.especie in ('recebido', 'tarifa') and r.banco_id is null then
      v_pend := v_pend || jsonb_build_object('motivo', 'sem_banco', 'dia', r.dia, 'conta_ixc', r.banco_ixc, 'valor', r.valor, 'plano', r.codigo);
      continue;
    end if;
    -- caixa daquele dia já fechado: não mexe, avisa
    if coalesce(r.banco_id, r.t_conta) is not null then
      v_trava := caixa_trava_ate(coalesce(r.banco_id, r.t_conta));
      if v_trava is not null and coalesce(r.dia, r.t_dia) <= v_trava then
        v_pend := v_pend || jsonb_build_object('motivo', 'caixa_fechado', 'dia', coalesce(r.dia, r.t_dia), 'banco', coalesce(r.banco_id, r.t_conta),
          'valor', coalesce(r.valor, 0), 'lancado', coalesce(r.t_valor, 0), 'plano', r.codigo, 'tarifa', coalesce(r.especie, '') = 'tarifa');
        continue;
      end if;
    end if;
    begin
      if r.chave is null then
        if r.t_chave ~ '^[pc]\|' then delete from lancamentos where id = r.lanc_id;                -- previsão que já entrou, virou boleto ou foi cancelada
        else update lancamentos set deletado = true, deletado_em = now(), deletado_por = 'IXC' where id = r.lanc_id; end if;
        v_sairam := v_sairam + 1;
      elsif r.lanc_id is null then
        insert into lancamentos (tipo, data, data_original, data_efetivacao, status, plano, conta, conta_id, a_receber, recebido, a_pagar, pago,
                                 valor_liquido, historico, origem, origem_chave, origem_info)
        values (r.tipo, r.dia, r.dia, case when r.especie in ('recebido', 'tarifa') then r.dia end, r.status, r.plano, r.banco, r.banco_id,
                case when r.especie in ('previsto', 'projetado') then r.valor else 0 end, case when r.especie = 'recebido' then r.valor else 0 end, 0,
                case when r.especie = 'tarifa' then r.valor else 0 end,
                case r.especie when 'recebido' then r.valor when 'tarifa' then -r.valor else 0 end,
                r.historico, 'ixc', r.chave, jsonb_strip_nulls(jsonb_build_object('clientes', r.clientes, 'qtd', r.qtd)));
        v_novas := v_novas + 1;
      else
        update lancamentos set plano = r.plano, conta = r.banco, conta_id = r.banco_id, historico = r.historico,
               a_receber = case when r.especie in ('previsto', 'projetado') then r.valor else 0 end, recebido = case when r.especie = 'recebido' then r.valor else 0 end,
               pago = case when r.especie = 'tarifa' then r.valor else 0 end,
               valor_liquido = case r.especie when 'recebido' then r.valor when 'tarifa' then -r.valor else 0 end,
               origem_info = jsonb_strip_nulls(jsonb_build_object('clientes', r.clientes, 'qtd', r.qtd))
         where id = r.lanc_id;
        v_mudadas := v_mudadas + 1;
      end if;
    exception when others then
      -- uma linha recusada não derruba as outras
      v_pend := v_pend || jsonb_build_object('motivo', 'recusado', 'dia', coalesce(r.dia, r.t_dia, r.t_data), 'banco', coalesce(r.banco_id, r.t_conta), 'valor', r.valor, 'erro', left(sqlerrm, 160));
    end;
  end loop;
  -- a tarifa que chegou abate a projeção do mês
  begin v_proj := ixc_receber_projetar(); exception when others then v_proj := jsonb_build_object('erro', left(sqlerrm, 160)); end;
  -- prova dos nove: o que o IXC tem é o que ficou no Livro Diário, mais as pendências
  select jsonb_build_object('em', now(), 'desde', v_de, 'novas', v_novas, 'mudadas', v_mudadas, 'sairam', v_sairam, 'pendencias', jsonb_array_length(v_pend),
      'ixc', coalesce((select sum(b.valor) from ixc_areceber_baixas b where not b.removido and b.dia >= v_de), 0),
      'diario', coalesce((select sum(l.recebido) from lancamentos l where l.origem = 'ixc' and not l.deletado and l.status = 'Recebido'), 0),
      'faltando', coalesce((select sum((x->>'valor')::numeric - coalesce((x->>'lancado')::numeric, 0)) from jsonb_array_elements(v_pend) x where not coalesce((x->>'tarifa')::boolean, false)), 0))
    into v_res;
  v_res := v_res || jsonb_build_object('projecao', v_proj, 'confere', abs((v_res->>'ixc')::numeric - (v_res->>'diario')::numeric - (v_res->>'faltando')::numeric) < 0.005);
  update ixc_sync_config set receber_lancado = v_res, receber_pendencias = nullif(v_pend, '[]'::jsonb) where id = 1;
  perform set_config('ixc.receber', '', true);
  return v_res;
end $$;
revoke all on function public.ixc_receber_lancar() from public, anon, authenticated;
grant execute on function public.ixc_receber_lancar() to service_role;

-- ---------- a projeção da tarifa ----------
/* A equipe deixa no Contas a Pagar uma conta por mês só para ter noção do gasto com boleto
   ("TARIFA BOLETO", R$ 130, na Lytex) e abatia dela, à mão, a tarifa de cada dia. A tarifa agora
   vem do IXC, e é ela que abate: vira parte paga da conta do mês, que mostra só o que falta.
   A projeção nunca vai ao IXC, porque lá a tarifa já sai sozinha (ver ixc_pagar_envio_itens).
   A do ModoBank não entra nisso: é conta comum, lançada pela equipe.
   ENCERRADA em 29/12/2026, a pedido: não há mais projeção (as contas de dezembro e de 2027 foram
   canceladas), e a tarifa da Lytex fica no Livro Diário como uma saída por dia. A regra continua
   aqui só para que uma "TARIFA BOLETO" digitada na Lytex nunca vá em dobro para o IXC. */
alter table public.ixc_sync_config add column if not exists receber_projecao_encerra boolean not null default false;
comment on column public.ixc_sync_config.receber_projecao_encerra is 'Passado o vencimento, o que sobrou da projeção da tarifa sai sozinho (cancelado por "IXC").';

create or replace function public.ixc_receber_eh_projecao(p_plano text, p_banco bigint, p_vence date)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if p_vence is null or p_banco is null or split_part(coalesce(p_plano, ''), ' ', 1) <> '4.1.2' then return false; end if;
  if p_vence < date_trunc('month', ixc_receber_inicio()) then return false; end if;      -- do mês da virada em diante
  -- só nas contas em que o IXC lança a tarifa sozinho (hoje, a Lytex)
  return exists (select 1 from ixc_areceber_tarifas x join ixc_receber_bancos k on k.ixc_contas_id = x.banco_ixc where k.banco_id = p_banco);
end $$;
revoke all on function public.ixc_receber_eh_projecao(text, bigint, date) from public, anon, authenticated;

create or replace function public.ixc_receber_projetar(p_hoje date default null)        -- p_hoje: só para os testes
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p record; v_hoje date := coalesce(p_hoje, (now() at time zone 'America/Fortaleza')::date); v_encerra boolean; v_ini date; v_fim date;
  v_desde date := date_trunc('month', ixc_receber_inicio())::date;      -- no mês da virada, a tarifa que a equipe já abateu à mão também conta
  v_ja numeric; v_total numeric; v_resto numeric; v_fecha boolean; v_abatidas int := 0; v_encerradas int := 0;
begin
  if coalesce(current_setting('ixc.receber', true), '') <> 'on' then raise exception 'Só a leitura do IXC abate a projeção' using errcode = '42501'; end if;
  select c.receber_projecao_encerra into v_encerra from ixc_sync_config c where c.id = 1;
  for p in
    -- uma por conta e mês; a encerrada por aqui volta se a tarifa for estornada no IXC
    select distinct on (l.conta_id, date_trunc('month', l.data)) l.id, l.data, l.conta_id, l.a_pagar, l.ja_quitado, l.valor_total_titulo, coalesce(l.cancelado, false) as fechada, l.historico
      from lancamentos l
     where l.tipo = 'pagar' and l.origem is null and l.parcial_de is null and not l.deletado and l.data >= v_desde
       and (l.status = 'A Pagar' or (coalesce(l.cancelado, false) and l.cancelado_por = 'IXC'))
       and ixc_receber_eh_projecao(l.plano, l.conta_id, l.data)
     order by l.conta_id, date_trunc('month', l.data), (l.rec_group_id is null), l.data desc, l.id
  loop
    v_ini := date_trunc('month', p.data)::date; v_fim := (v_ini + interval '1 month')::date - 1;
    update lancamentos f set parcial_de = p.id
     where f.origem = 'ixc' and f.tipo = 'pagar' and not f.deletado and f.conta_id = p.conta_id
       and f.data_efetivacao between v_ini and v_fim and f.parcial_de is distinct from p.id;
    select coalesce(sum(f.pago), 0) into v_ja from lancamentos f
     where f.parcial_de = p.id and f.tipo = 'pagar' and f.status = 'Pago' and not f.deletado and not coalesce(f.cancelado, false);
    -- aberta, o total é o que falta mais o já abatido: se a equipe mudou o valor da projeção, vale o dela
    v_total := case when p.fechada then coalesce(p.valor_total_titulo, 0) else coalesce(p.a_pagar, 0) + coalesce(p.ja_quitado, 0) end;
    v_resto := greatest(v_total - v_ja, 0);
    v_fecha := (v_resto = 0 and v_ja > 0) or (v_encerra and v_hoje > p.data and (p.data >= v_fim - 3 or v_hoje > v_fim));
    if v_ja = coalesce(p.ja_quitado, 0) and v_fecha = p.fechada then continue; end if;        -- nada mudou: não regrava
    update lancamentos l set parcial = v_ja > 0, ja_quitado = nullif(v_ja, 0), valor_total_titulo = v_total,
           a_pagar = case when v_fecha then 0 else v_resto end, status = case when v_fecha then 'Cancelado' else 'A Pagar' end, cancelado = v_fecha,
           cancelado_em = case when v_fecha then coalesce(l.cancelado_em, now()) end, cancelado_por = case when v_fecha then 'IXC' end,
           historico = regexp_replace(coalesce(p.historico, ''), '\s*\[CANCELADO [^\]]*\]\s*$', '')
             || case when v_fecha and v_resto > 0 then ' [CANCELADO ' || to_char(v_hoje, 'DD/MM/YYYY') || ' — era R$ ' || replace(to_char(v_resto, 'FM999999990.00'), '.', ',') || ']' else '' end
     where l.id = p.id;
    if v_fecha and not p.fechada then
      v_encerradas := v_encerradas + 1;
      insert into auditoria (usuario_nome, acao, modulo, registro_tabela, registro_id, detalhe)
      values ('MoviOne', 'cancelamento', 'Contas a Pagar', 'lancamentos', p.id::text, 'Projeção do mês encerrada: a tarifa do IXC somou R$ ' || replace(to_char(v_ja, 'FM999999990.00'), '.', ',')
              || case when v_resto > 0 then ' e sobraram R$ ' || replace(to_char(v_resto, 'FM999999990.00'), '.', ',') else ' e usou tudo' end);
    else v_abatidas := v_abatidas + 1; end if;
  end loop;
  return jsonb_build_object('abatidas', v_abatidas, 'encerradas', v_encerradas);
end $$;
revoke all on function public.ixc_receber_projetar(date) from public, anon, authenticated;

-- ---------- a linha do IXC só muda pela leitura ----------
create or replace function public.ixc_receber_protege()
returns trigger language plpgsql security definer set search_path = public as $$
declare v lancamentos%rowtype;
begin
  if coalesce(current_setting('ixc.receber', true), '') = 'on' then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    new.origem := null; new.origem_chave := null; new.origem_info := null;         -- ninguém mais marca como vinda do IXC
    return new;
  end if;
  if old.origem is distinct from 'ixc' then
    if tg_op = 'UPDATE' then new.origem := old.origem; new.origem_chave := old.origem_chave; new.origem_info := old.origem_info; end if;
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then return null; end if;                                    -- ignora: a tela pode estar com a lista velha
  v := old;                                                                         -- idem: fica como estava, menos a conferência do extrato
  v.conciliado := new.conciliado; v.conciliado_em := new.conciliado_em; v.conciliado_por := new.conciliado_por; v.conciliado_fitid := new.conciliado_fitid;
  return v;
end $$;
create or replace trigger a_ixc_receber_protege before insert or update or delete on public.lancamentos
  for each row execute function public.ixc_receber_protege();                      -- "a_": antes da trava do caixa

-- ---------- as outras peças que olham a tabela lancamentos ----------
-- A tarifa entra como conta paga (4.1.2), mas nasceu no IXC: não avisa no WhatsApp e
-- NUNCA volta para o IXC pelo envio do contas a pagar. A projeção que ela abate também não.
-- Cada função recebe só a condição, por cima da versão que estiver no banco (o texto completo
-- delas está em aviso-financeiro-eventos.sql, ixc-pagar.sql e ixc-pagar-envio.sql).
do $$
declare x record; d text; a text;
begin
  for x in select * from (values
      ('atend_fin_evento', array[$a$  if new.tipo is distinct from 'pagar' then return null; end if;$a$,
          $a$  if new.tipo is distinct from 'pagar' or new.origem = 'ixc' then return null; end if;$a$],
        -- "ixc.receber": a leitura mexendo na projeção não é pagamento nem cancelamento da equipe
        $b$  if new.tipo is distinct from 'pagar' or new.origem = 'ixc' or coalesce(current_setting('ixc.receber', true), '') = 'on' then return null; end if;$b$),
      ('ixc_pagar_titulos_movione', array[$a$where l.tipo = 'pagar' and not l.deletado and l.parcial_de is null$a$],
        $b$where l.tipo = 'pagar' and l.origem is distinct from 'ixc' and not l.deletado and l.parcial_de is null$b$),
      ('ixc_pagar_envio_itens', array[$a$and l.tipo = 'pagar' and l.parcial_de is null and l.data >= cfg.desde$a$],
        $b$and l.tipo = 'pagar' and l.origem is distinct from 'ixc' and l.parcial_de is null and l.data >= cfg.desde$b$),
      -- a projeção da tarifa fica só no MoviOne (a não ser que alguém mande de propósito)
      ('ixc_pagar_envio_itens', array[$a$coalesce(aj.ignorar, false) as ignorar, coalesce(aj.forcar, false) as forcar,$a$],
        $b$(coalesce(aj.ignorar, false) or (public.ixc_receber_eh_projecao(t.plano, t.conta_id, t.data) and not coalesce(aj.forcar, false))) as ignorar, coalesce(aj.forcar, false) as forcar,$b$),
      ('ixc_pagar_envio_itens', array[$a$      and f.tipo = 'pagar' and not f.deletado and f.status = 'Pago' and not coalesce(f.cancelado, false)
      and f.data_efetivacao is not null$a$],
        $b$      and f.tipo = 'pagar' and f.origem is distinct from 'ixc' and not f.deletado and f.status = 'Pago' and not coalesce(f.cancelado, false)
      and f.data_efetivacao is not null$b$)
    ) v (funcao, antes, depois)
  loop
    select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = x.funcao;
    if d is null then raise notice '% não existe neste banco', x.funcao; continue; end if;
    if position(x.depois in d) > 0 then continue; end if;
    select z into a from unnest(x.antes) z where (length(d) - length(replace(d, z, ''))) / length(z) = 1 limit 1;
    if a is null then raise exception 'não achei onde pôr a condição em %', x.funcao; end if;
    execute replace(d, a, x.depois);
  end loop;
end $$;

-- ============================================================================
-- PARTE 3 · O QUE A TELA LÊ
-- ============================================================================
/* Tudo o que a tela Contas a Receber precisa, numa chamada: títulos e recebimentos
   dos últimos 12 meses e tudo o que está em aberto, de qualquer data. Vem enxuto
   (listas sem nome de campo, dinheiro em centavos), porque a lista é grande. O título
   leva no fim a forma da baixa (M à mão, R retorno do banco) e cada recebimento o tipo
   (P Pix, B boleto, D dinheiro, CD cartão). Com
   p_versao igual à que a tela já tem, ou 'estado', volta só o estado da leitura. */
create or replace function public.ixc_receber_ler(p_versao text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_desde date := (date_trunc('month', now() at time zone 'America/Fortaleza') - interval '12 months')::date;
  v_versao text; v jsonb;
begin
  if not public.ixc_receber_pode_ler() then raise exception 'Seu usuário não pode ver o Contas a Receber' using errcode = '42501'; end if;
  -- 'f2': a forma de pagamento e a baixa à mão ou automática entraram (30/12/2026); muda a versão de quem já tinha a tela aberta
  v_versao := md5(concat_ws('|', 'f2', v_hoje, (select max(mudou_em) from ixc_areceber), (select max(mudou_em) from ixc_areceber_baixas),
    (select max(mudou_em) from ixc_areceber_tarifas), (select count(*) from ixc_receber_bancos),
    (select count(*) || ':' || sum(l.a_receber) from lancamentos l where l.origem = 'ixc' and not l.deletado and l.origem_chave like 'c|%')));
  select jsonb_build_object('versao', v_versao, 'hoje', v_hoje, 'desde', v_desde, 'modo', c.receber_modo, 'lido_em', c.receber_em, 'inteira_em', c.receber_completo_em,
      'lendo', coalesce(c.receber_rodando_desde > now() - interval '2 minutes', false),
      'erro', case when coalesce((c.receber_resultado->>'ok')::boolean, true) then null else c.receber_resultado->>'erro' end,
      'suspeita', c.receber_resultado->>'suspeita', 'tentou_em', c.receber_resultado->>'em', 'erro_diario', c.receber_resultado->'diario'->>'erro',
      'erro_transf', c.receber_resultado->'transferencias'->>'erro',
      'diario_desde', ixc_receber_inicio(), 'lancado', c.receber_lancado,
      'pendencias', coalesce((select jsonb_agg(x || jsonb_build_object('conta', coalesce(b.nome, cb.descricao, 'Conta ' || (x->>'conta_ixc') || ' do IXC')))
                                from jsonb_array_elements(coalesce(c.receber_pendencias, '[]'::jsonb)) x
                                left join bancos b on b.id = (x->>'banco')::bigint left join ixc_contas_bancarias cb on cb.id = (x->>'conta_ixc')::bigint), '[]'::jsonb))
    into v from ixc_sync_config c where c.id = 1;
  if p_versao in (v_versao, 'estado') then return v || jsonb_build_object('igual', true); end if;

  return v || (with ti as materialized (
      select t.*, y.codigo from ixc_areceber t join ixc_receber_tipos() y on y.titulo_id = t.id
       where not t.removido and t.vencimento is not null and (t.status in ('A', 'P') or t.vencimento >= v_desde
          or exists (select 1 from ixc_areceber_baixas b where b.titulo_id = t.id and not b.removido and b.dia >= v_desde))
    ), ba as materialized (
      select b.*, k.banco_id from ixc_areceber_baixas b join ti on ti.id = b.titulo_id left join ixc_receber_bancos k on k.ixc_contas_id = b.banco_ixc
       where not b.removido and b.valor <> 0
    ), cl as (
      select distinct on (c.ixc_id) c.ixc_id, coalesce(nullif(btrim(c.nome), ''), nullif(btrim(c.razao), ''), 'Cliente ' || c.ixc_id) as nome, coalesce(btrim(c.bairro), '') as bairro,
             -- internet: A ligada, B bloqueada, D sem contrato ativo
             coalesce((select case when bool_or(t.status_acesso = 'A') then 'A' else 'B' end from clientes_contratos t where t.cliente_id = c.id and t.status_contrato = 'A'), 'D') as net
        from clientes c where c.ixc_id in (select ixc_cliente_id from ti) order by c.ixc_id, c.id
    )
    select jsonb_build_object(
      'bancos', coalesce((select jsonb_agg(jsonb_build_array(z.id, z.nome) order by z.id) from (
          select b.id, b.nome from bancos b where b.id in (select banco_id from ixc_receber_bancos)
          union select -x.banco_ixc, coalesce(max(cb.descricao), 'Conta ' || x.banco_ixc || ' do IXC') from ba x left join ixc_contas_bancarias cb on cb.id = x.banco_ixc
                 where x.banco_id is null and x.banco_ixc is not null group by x.banco_ixc) z), '[]'::jsonb),
      'clientes', coalesce((select jsonb_object_agg(cl.ixc_id, jsonb_build_array(cl.nome, cl.bairro, cl.net)) from cl), '{}'::jsonb),
      'titulos', coalesce((select jsonb_agg(jsonb_build_array(ti.id, ti.ixc_cliente_id, ti.vencimento, ti.emissao, round(ti.valor * 100)::bigint, round(ti.aberto * 100)::bigint,
          ti.status, right(ti.codigo, 1), case when ti.proporcional then 1 else 0 end, ti.ixc_contrato_id, ti.forma) order by ti.vencimento, ti.id) from ti), '[]'::jsonb),
      'baixas', coalesce((select jsonb_agg(jsonb_build_array(ba.titulo_id, ba.dia, coalesce(ba.banco_id, -ba.banco_ixc, 0), round(ba.valor * 100)::bigint,
          round(ba.acrescimo * 100)::bigint, round(ba.desconto * 100)::bigint, ba.tipo_recebimento) order by ba.dia, ba.id) from ba), '[]'::jsonb),
      'tarifas', coalesce((select jsonb_agg(jsonb_build_array(x.dia, coalesce(k.banco_id, -x.banco_ixc), round(x.valor * 100)::bigint) order by x.dia, x.id)
          from ixc_areceber_tarifas x left join ixc_receber_bancos k on k.ixc_contas_id = x.banco_ixc where not x.removido and x.dia >= v_desde), '[]'::jsonb),
      -- a previsão pelos contratos: dia, quantos contratos e quanto
      'previsao', coalesce((select jsonb_agg(jsonb_build_array(l.data, (l.origem_info->>'qtd')::int, round(l.a_receber * 100)::bigint) order by l.data)
          from lancamentos l where l.origem = 'ixc' and not l.deletado and l.origem_chave like 'c|%'), '[]'::jsonb)));
end $$;
revoke all on function public.ixc_receber_ler(text) from public, anon;
grant execute on function public.ixc_receber_ler(text) to authenticated, service_role;

/* Quem está dentro de uma linha do Livro Diário (r|dia|banco|plano), do que está em aberto
   (p|vencimento) ou da previsão pelos contratos (c|vencimento ou c|mês): cliente, título (ou
   contrato), vencimento e valor. */
create or replace function public.ixc_receber_detalhe(p_chave text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare k text[] := string_to_array(p_chave, '|'); v_dia date;
begin
  if not public.ixc_receber_pode_ler() then raise exception 'Seu usuário não pode ver o Contas a Receber' using errcode = '42501'; end if;
  if coalesce(p_chave, '') !~ '^(r\|\d{4}-\d{2}-\d{2}\|\d{1,9}\|\d\.\d\.\d{1,2}|p\|\d{4}-\d{2}-\d{2}|c\|\d{4}-\d{2}(-\d{2})?)$' then return '[]'::jsonb; end if;
  if k[1] = 'c' then
    return coalesce((select jsonb_agg(jsonb_build_object('contrato', v.contrato, 'cliente', c.nome, 'venc', v.dia, 'valor', v.valor, 'codigo', '3.1.1') order by v.dia, c.nome, v.contrato)
      from ixc_receber_previsao() v left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = v.cliente order by z.id limit 1) c on true
     where to_char(v.dia, 'YYYY-MM-DD') like k[2] || '%'), '[]'::jsonb);
  end if;
  v_dia := k[2]::date;
  return coalesce((select jsonb_agg(jsonb_build_object('titulo', x.titulo_id, 'cliente', x.nome, 'venc', x.vencimento, 'valor', x.valor, 'codigo', x.codigo) order by x.valor desc, x.titulo_id)
    from (select m.titulo_id, m.vencimento, m.valor, m.codigo, c.nome
            from ixc_receber_movimento(v_dia, v_dia) m left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = m.cliente order by z.id limit 1) c on true
           where k[1] = 'r' and m.banco_id = k[3]::bigint and m.codigo = k[4]
          union all
          select t.id, t.vencimento, t.aberto, '3.1.1', c.nome
            from ixc_areceber t left join lateral (select coalesce(nullif(btrim(z.nome), ''), z.razao) as nome from clientes z where z.ixc_id = t.ixc_cliente_id order by z.id limit 1) c on true
           where k[1] = 'p' and t.vencimento = v_dia and not t.removido and t.status in ('A', 'P') and t.aberto > 0) x), '[]'::jsonb);
end $$;
revoke all on function public.ixc_receber_detalhe(text) from public, anon;
grant execute on function public.ixc_receber_detalhe(text) to authenticated, service_role;

-- ---------- agendador: de 15 em 15 minutos das 7h às 22h, e uma leitura inteira de madrugada ----------
create or replace function public.ixc_receber_na_hora(p_agora timestamptz default now())
returns boolean language sql stable set search_path = public as $$
  select extract(hour from x.t) between 7 and 21 or (extract(hour from x.t) = 2 and extract(minute from x.t) < 15)
    from (select p_agora at time zone 'America/Fortaleza' as t) x
$$;
-- (rodar uma vez, no banco de produção)
-- select cron.schedule('ixc-receber', '7,22,37,52 * * * *', $cron$
-- select net.http_post(
--   url := 'https://movicontrol.vercel.app/api/ixc-sync',
--   body := jsonb_build_object('acao', 'receber'),
--   headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-token', c.token),
--   timeout_milliseconds := 60000)
-- from public.ixc_sync_config c
-- where c.id = 1 and c.receber_modo <> 'desligado' and public.ixc_receber_na_hora()
--   and (c.receber_rodando_desde is null or c.receber_rodando_desde < now() - interval '2 minutes')
-- $cron$);
