-- ============================================================================
-- CONTAS A PAGAR: MoviOne → IXC · Etapa 2 (gravação no IXC)
-- ----------------------------------------------------------------------------
-- O MoviOne é o controle. O que a equipe faz aqui vai para o pagar do IXC:
--   criar   título novo do MoviOne vira título no IXC (fn_apagar), pelo de-para
--   baixar  título pago no MoviOne baixa no IXC (botao_pagar_26409)
--   estornar a baixa que o MoviOne mandou não vale mais (título reaberto,
--           apagado, cancelado ou com o pagamento mudado aqui): desfaz no IXC.
--           Nunca vai sozinho: espera o administrador no botão
--   cancelar título cancelado/apagado no MoviOne sai do IXC, se foi o MoviOne
--           que o criou lá e ninguém pagou
--   editar  (só aviso por enquanto) o título mudou depois de criado no IXC
-- Modos (ixc_sync_config.pagar_modo): 'teste' calcula a fila e só manda o que
-- um administrador mandar, um por um; 'ativo' manda sozinho a cada rodada.
-- Só acréscimos: aplicado em migrações pequenas (8, 9 e 10; a parte 9 foi
-- reaplicada como 11: a baixa do título que o MoviOne criou nunca é "antiga").
-- ============================================================================

-- ======================= parte 8: tabelas e configuração =====================
-- conta do razão da conta de pagamento: é o id_conta da baixa no IXC
alter table public.ixc_contas_bancarias add column if not exists id_planejamento bigint;

-- envio: a partir de quando, quantos dias à frente e quantos por rodada
alter table public.ixc_sync_config add column if not exists pagar_envio_desde timestamptz;
alter table public.ixc_sync_config add column if not exists pagar_envio_dias integer not null default 35;
alter table public.ixc_sync_config add column if not exists pagar_envio_lote integer not null default 10;
-- pagamento em partes, conta que mudou de valor e estorno de uma parte: ligado, o MoviOne
-- faz no IXC; desligado, a fila mostra como "à mão"
alter table public.ixc_sync_config add column if not exists pagar_partes boolean not null default false;
-- juros e multa que o MoviOne separa na hora de pagar: ligado, vão ao IXC como conta própria;
-- desligado, a equipe lança lá (até 12/2026 iam dentro da baixa do título, à mão)
alter table public.ixc_sync_config add column if not exists pagar_juros boolean not null default false;
alter table public.ixc_sync_config add column if not exists pagar_envio_em timestamptz;
alter table public.ixc_sync_config add column if not exists pagar_envio_resultado jsonb;

-- tudo o que o MoviOne mandou ao IXC (ou tentou): é também a memória do que
-- foi criado/baixado por aqui (só isso o MoviOne pode estornar ou tirar do IXC)
create table if not exists public.ixc_pagar_envios (
  id bigserial primary key,
  lancamento_id bigint not null,
  operacao text not null check (operacao in ('criar', 'baixar', 'estornar', 'cancelar', 'editar', 'vincular')),
  ixc_apagar_id bigint,
  situacao text not null check (situacao in ('enviado', 'erro')),
  modo text,
  pedido jsonb,
  resposta jsonb,
  erro text,
  feito_por text,
  criado_em timestamptz not null default now()
);
create index if not exists ixc_pagar_envios_lanc_idx on public.ixc_pagar_envios (lancamento_id, operacao, situacao);
create index if not exists ixc_pagar_envios_em_idx on public.ixc_pagar_envios (criado_em desc);
comment on table public.ixc_pagar_envios is 'O que o MoviOne mandou ao pagar do IXC (criar, baixar, estornar, cancelar), com a resposta.';

-- escolhas da equipe por título: fornecedor (plano com vários), outra conta,
-- não mandar, mandar mesmo sendo de antes do início do envio
create table if not exists public.ixc_pagar_ajustes (
  lancamento_id bigint primary key,
  ixc_fornecedor_id bigint,
  ixc_conta_id bigint,
  ixc_contas_id bigint,
  tipo_pagamento text,
  ignorar boolean not null default false,
  forcar boolean not null default false,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
comment on table public.ixc_pagar_ajustes is 'Escolhas por título para o envio ao IXC (fornecedor, contas, não mandar, mandar mesmo assim).';

alter table public.ixc_pagar_envios enable row level security;
alter table public.ixc_pagar_ajustes enable row level security;
do $$
declare t text;
begin
  foreach t in array array['ixc_pagar_envios', 'ixc_pagar_ajustes'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_ler') then
      execute format('create policy %I on public.%I for select to authenticated using (public.ixc_pagar_pode_ler())', t || '_ler', t);
    end if;
  end loop;
end $$;

-- ================ parte 12: a mesma conta com outro valor ====================
-- O par automático (ixc_pagar_candidatos) exige valor igual. A conta que veio com
-- outro valor (a energia, o salário reajustado só de um lado) ficava sem par, e o
-- envio criaria uma segunda no IXC. Aqui o NOME decide, e só para perguntar: a fila
-- segura o título até a equipe dizer se é a mesma. Nada é vinculado sozinho.
-- (vem antes da parte 9 porque a fila usa estas funções)

-- As palavras que dizem que conta é: sem acento, sem o que vem entre parênteses ou
-- colchetes ("recorrência 3/6", "CANCELADO em..."), sem número, mês e palavra que
-- aparece em qualquer título.
create or replace function public.ixc_pagar_palavras(p_texto text)
returns text[]
language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct w order by w), '{}'::text[])
  from regexp_split_to_table(
         lower(translate(regexp_replace(coalesce(p_texto, ''), '<[^>]*>|\([^)]*\)|\[[^]]*\]', ' ', 'g'),
                         'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ',
                         'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC')), '[^a-z]+') w
  where length(w) >= 3
    and w <> all (array['com', 'das', 'dos', 'para', 'por', 'uma', 'mes', 'ref', 'referente', 'recorrencia', 'parcela',
                        'parcial', 'baixa', 'pagamento', 'compra', 'titulo', 'conta', 'contas', 'teste',
                        'jan', 'janeiro', 'fev', 'fevereiro', 'mar', 'marco', 'abr', 'abril', 'mai', 'maio', 'jun', 'junho',
                        'jul', 'julho', 'ago', 'agosto', 'set', 'setembro', 'out', 'outubro', 'nov', 'novembro', 'dez', 'dezembro'])
$$;

-- De 0 a 1: quantas palavras do texto mais curto aparecem no outro. Palavra igual, ou
-- com o mesmo começo (água/águas, telecom/telecon, doação/doações): pelo menos 4 letras
-- e 60% da menor das duas.
create or replace function public.ixc_pagar_semelhanca(p_a text[], p_b text[])
returns numeric
language sql immutable set search_path = public as $$
  select case when coalesce(cardinality(p_a), 0) = 0 or coalesce(cardinality(p_b), 0) = 0 then 0 else (
    select count(*)::numeric
    from unnest(case when cardinality(p_a) <= cardinality(p_b) then p_a else p_b end) x
    where exists (
      select 1 from unnest(case when cardinality(p_a) <= cardinality(p_b) then p_b else p_a end) y
      where x = y
         or (least(length(x), length(y)) >= 4
             and left(x, greatest(4, ceil(least(length(x), length(y)) * 0.6)::int))
               = left(y, greatest(4, ceil(least(length(x), length(y)) * 0.6)::int))))
  ) / least(cardinality(p_a), cardinality(p_b)) end
$$;

-- Título do MoviOne x título do IXC, os dois sem par, com o mesmo nome (2 de cada 3
-- palavras, ou mais), no mesmo mês ou a até 15 dias. Sem texto, vale o nome do plano (ou
-- da conta contábil). Fora: o par que a equipe já recusou e o título marcado para não mandar.
-- Quando só uma parte do nome combina, a conta contábil do título no IXC tem de ser uma das
-- que a equipe já usou com aquele plano: "COMBUSTIVEL CARRO FIAT" não é o "REMENDO PNEU CARRO
-- FIAT" (28/12/2026). Nos 492 pares conferidos, nenhum deixa de ser reconhecido por isso.
-- A nota que volta serve para pôr em ordem e olha também o texto mais longo: "ENERGIA" é
-- mais igual a "ENERGIA" do que a "ENERGIA FILIAL".
-- Sem "security definer": chamada direto, vale a política das tabelas.
create or replace function public.ixc_pagar_parecidos(p_desde date, p_lancamentos bigint[] default null)
returns table (lanc_id bigint, ixc_id bigint, dias integer, nota numeric)
language sql stable set search_path = public as $$
  with m0 as (
    select t.id, t.data, t.plano, public.ixc_pagar_palavras(t.historico) as wh, public.ixc_pagar_palavras(t.plano) as wp
    from public.ixc_pagar_titulos_movione(p_desde) t
    where t.valor > 0 and (p_lancamentos is null or t.id = any (p_lancamentos))
      and not exists (select 1 from ixc_apagar_vinculos v where v.lancamento_id = t.id and v.situacao = 'confirmado')
      and not exists (select 1 from ixc_pagar_ajustes j where j.lancamento_id = t.id and j.ignorar)
  ),
  m as materialized (select m0.id, m0.data, m0.plano, case when cardinality(m0.wh) > 0 then m0.wh else m0.wp end as w from m0),
  i0 as (
    select a.id, a.data_vencimento as data, a.ixc_conta_id as conta, public.ixc_pagar_palavras(a.obs) as wo, public.ixc_pagar_palavras(pc.descricao) as wc
    from public.ixc_pagar_titulos_ixc(p_desde) a
    left join ixc_plano_contas pc on pc.id = a.ixc_conta_id
    where not exists (select 1 from ixc_apagar_vinculos v where v.ixc_apagar_id = a.id and v.situacao = 'confirmado')
  ),
  i as materialized (select i0.id, i0.data, i0.conta, case when cardinality(i0.wo) > 0 then i0.wo else i0.wc end as w from i0),
  -- as contas contábeis do IXC que já apareceram com cada plano, nos pares conferidos
  usadas as materialized (
    select distinct l.plano, a.ixc_conta_id as conta
    from ixc_apagar_vinculos v
    join lancamentos l on l.id = v.lancamento_id
    join ixc_apagar a on a.id = v.ixc_apagar_id
    where v.situacao = 'confirmado' and a.ixc_conta_id is not null
      and l.plano in (select m.plano from m)
  )
  select m.id, i.id, abs(m.data - i.data),
         round(s.nota * (1 + least(cardinality(m.w), cardinality(i.w))::numeric / greatest(cardinality(m.w), cardinality(i.w))) / 2, 2)
  from m
  join i on date_trunc('month', m.data) = date_trunc('month', i.data) or abs(m.data - i.data) <= 15
  cross join lateral (select public.ixc_pagar_semelhanca(m.w, i.w) as nota) s
  where s.nota >= 0.66
    and (s.nota >= 0.9 or i.conta is null
         or not exists (select 1 from usadas u where u.plano = m.plano)
         or exists (select 1 from usadas u where u.plano = m.plano and u.conta = i.conta))
    and not exists (select 1 from ixc_apagar_vinculos v
                    where v.ixc_apagar_id = i.id and v.lancamento_id = m.id and v.situacao = 'recusado')
$$;

-- Entre dois parecidos, qual mostrar primeiro: o do mesmo mês, depois o de mesmo valor, o
-- de nome mais igual, o de valor mais perto e o de dia mais perto. Só pelo dia, a conta do
-- mês vizinho passava na frente quando um sistema usa o dia 1º e o outro o dia do vencimento
-- (nos pares que a equipe já conferiu, o certo vinha primeiro em 436 de 485; assim, em 481).
create or replace function public.ixc_pagar_parecido_ordem(p_data_mov date, p_data_ixc date, p_nota numeric, p_valor_mov numeric, p_valor_ixc numeric)
returns numeric[]
language sql immutable set search_path = public as $$
  select array[case when date_trunc('month', p_data_mov::timestamp) = date_trunc('month', p_data_ixc::timestamp) then 0 else 1 end,
               case when abs(p_valor_mov - p_valor_ixc) <= 0.01 then 0 else 1 end,
               1 - p_nota, abs(p_valor_mov - p_valor_ixc), abs(p_data_mov - p_data_ixc)]::numeric[]
$$;

-- valor em reais, para os textos da fila
create or replace function public.ixc_pagar_rs(p_valor numeric)
returns text
language sql immutable set search_path = public as $$
  select 'R$ ' || translate(to_char(coalesce(p_valor, 0), 'FM999,999,999,990.00'), ',.', '.,')
$$;

-- ======================= parte 9: a fila (o que mandar) ======================
-- Uma linha por operação, com o grupo:
--   pronto    pode ir ao IXC (no teste, pelo botão; no ativo, sozinho)
--   falhou    já se tentou e não foi: não vai mais sozinho, só pelo botão, depois de conferir
--   pendente  falta algo (de-para, fornecedor, banco sem par, dúvida aberta, ou
--             parece uma conta que já está no IXC com outro valor)
--   antigo    é de antes do início do envio: só vai se a equipe mandar
--   manual    o IXC tem de ser ajustado à mão (baixa parcial, grupo, edição)
--   ignorado  a equipe marcou para não mandar
-- Títulos com vencimento além de pagar_envio_dias ficam de fora (entram depois). Em 29/12/2026
-- o prazo passou de 35 para 400 dias: as contas do ano ficam prontas nos dois sistemas.
create or replace function public.ixc_pagar_envio_itens(p_lancamento bigint default null)
returns table (
  lancamento_id bigint, operacao text, grupo text, motivo text, ixc_apagar_id bigint,
  data date, status text, valor numeric, pago numeric, data_efetivacao date, plano text, historico text,
  banco_id bigint, criado_em timestamptz,
  ixc_fornecedor_id bigint, ixc_conta_id bigint, ixc_contas_id bigint, ixc_contas_razao bigint, ixc_contas_caixa boolean,
  tipo_pagamento text, sug_conta_id bigint, sug_fornecedor_id bigint, varios_fornecedores boolean,
  ixc_status text, ixc_valor numeric, ixc_aberto numeric, ixc_vencimento date)
language sql stable security definer set search_path = public as $$
  with cfg0 as (
    -- sem início gravado (modo teste), vale o começo de hoje (horário de Fortaleza)
    select coalesce(c.pagar_desde, date '2026-01-01') as desde,
           coalesce(c.pagar_envio_desde, date_trunc('day', now() at time zone 'America/Fortaleza') at time zone 'America/Fortaleza') as inicio,
           coalesce(c.pagar_envio_dias, 35) as dias, c.pagar_partes as partes, c.pagar_juros as juros, c.pagar_conta_desde as conta_desde,
           (now() at time zone 'America/Fortaleza')::date as hoje
    from ixc_sync_config c where c.id = 1
  ),
  cfg as (select cfg0.*, (cfg0.inicio at time zone 'America/Fortaleza')::date as inicio_dia from cfg0),
  filhos as (
    select f.parcial_de as pai, sum(coalesce(f.pago, 0)) as pago
    from lancamentos f
    where f.tipo = 'pagar' and not f.deletado and f.parcial_de is not null
      and f.status = 'Pago' and not coalesce(f.cancelado, false)
    group by f.parcial_de
  ),
  t as (
    select l.id, l.data, l.status, l.plano, l.conta_id, l.historico, l.data_efetivacao, l.created_at, l.estornado, l.estornado_em,
           coalesce(l.pago, 0) as pago,
           round(coalesce(nullif(l.valor_total_titulo, 0),
                 case when l.status = 'Pago' then coalesce(l.pago, 0) else coalesce(l.a_pagar, 0) end + coalesce(fi.pago, 0)), 2) as valor,
           (l.deletado or coalesce(l.cancelado, false) or coalesce(l.status, '') = 'Cancelado') as fora,
           (l.rec_group_id is not null) as mensal,
           l.deletado as apagado, coalesce(l.a_pagar, 0) as a_pagar, l.cancelado_em,
           (coalesce(l.historico, '') ~* '^\s*(juros|multa)\s+ref') as acrescimo
    from lancamentos l
    left join filhos fi on fi.pai = l.id
    cross join cfg
    where public.ixc_pagar_pode_ler()
      and l.tipo = 'pagar' and l.origem is distinct from 'ixc' and l.parcial_de is null and l.data >= cfg.desde
      -- juros e multa que o MoviOne separa na hora de pagar: na baixa à mão iam junto do
      -- título no IXC; com a baixa mandada daqui, são lançados à parte (ver pagar_juros)
      and (coalesce(l.historico, '') !~* '^\s*(juros|multa)\s+ref' or l.created_at >= cfg.inicio)
      -- a parte paga (parcial_de) é procurada pelo título dela
      and (p_lancamento is null or l.id = coalesce((select x.parcial_de from lancamentos x where x.id = p_lancamento), p_lancamento))
  ),
  v as (
    select vv.lancamento_id, vv.ixc_apagar_id, vv.tipo,
           count(*) over (partition by vv.ixc_apagar_id) as n_no_ixc
    from ixc_apagar_vinculos vv where vv.situacao = 'confirmado'
  ),
  env as (
    select e.lancamento_id,
           max(e.ixc_apagar_id) filter (where e.operacao in ('criar', 'vincular') and e.situacao = 'enviado') as ixc_criado,
           max(e.criado_em) filter (where e.operacao = 'baixar' and e.situacao = 'enviado') as baixou_em,
           max(e.criado_em) filter (where e.operacao = 'estornar' and e.situacao = 'enviado') as estornou_em,
           -- de_novo: a tentativa nem conseguiu ler o IXC, nada foi mandado, pode repetir
           max(e.criado_em) filter (where e.operacao = 'estornar' and e.situacao = 'erro'
                                      and coalesce(e.resposta->>'de_novo', '') <> 'true') as estorno_falhou_em
    from ixc_pagar_envios e group by e.lancamento_id
  ),
  -- a última baixa que o MoviOne mandou: em que título do IXC e com que dados (o que
  -- não estiver no formato que o servidor grava vira nulo, e nulo não se compara)
  ub as (
    select distinct on (e.lancamento_id) e.lancamento_id, e.ixc_apagar_id as baixa_ixc,
           substring(e.pedido->>'data' from '^\d{2}/\d{2}/\d{4}$') as baixa_data,
           substring(e.pedido->>'debito' from '^\d+,\d{2}$') as baixa_valor,
           substring(e.pedido->>'conta_' from '^\d+$') as baixa_conta
    from ixc_pagar_envios e
    where e.operacao = 'baixar' and e.situacao = 'enviado'
    order by e.lancamento_id, e.criado_em desc, e.id desc
  ),
  -- o valor e o vencimento que o MoviOne mandou por último: se aqui segue igual e lá está
  -- diferente, quem mudou foi alguém no IXC
  um as (
    select distinct on (e.lancamento_id) e.lancamento_id,
           substring(e.pedido->>'valor' from '^\d+\.\d{2}$') as foi_valor,
           substring(e.pedido->>'data_vencimento' from '^\d{2}/\d{2}/\d{4}$') as foi_venc
    from ixc_pagar_envios e
    where e.operacao in ('criar', 'editar') and e.situacao = 'enviado'
    order by e.lancamento_id, e.criado_em desc, e.id desc
  ),
  -- as tentativas que não deram certo desde a última que deu (a que nem chegou a mandar nada
  -- não conta). "parar": o IXC respondeu e o resultado não foi o esperado, ou a resposta da
  -- baixa se perdeu: repetir sozinho poderia pagar duas vezes
  falhas as (
    select e.lancamento_id, e.operacao, count(*) as n, bool_or(coalesce(e.resposta->>'parar', '') = 'true') as parar,
           (array_agg(e.erro order by e.criado_em desc, e.id desc))[1] as erro
    from ixc_pagar_envios e
    where e.situacao = 'erro' and 'true' not in (coalesce(e.resposta->>'nao_foi', ''), coalesce(e.resposta->>'de_novo', ''))
      and not exists (select 1 from ixc_pagar_envios o
                      where o.lancamento_id = e.lancamento_id and o.operacao = e.operacao and o.situacao = 'enviado'
                        and (o.criado_em, o.id) > (e.criado_em, e.id))
    group by e.lancamento_id, e.operacao
  ),
  cand as (select distinct c.lanc_id from cfg, public.ixc_pagar_candidatos(cfg.desde) c),
  par as (
    select l.plano, l.historico, (l.rec_group_id is not null) as mensal, coalesce(cb.tipo_conta = 'C', false) as do_caixa,
           a.ixc_conta_id, a.ixc_fornecedor_id, nullif(btrim(a.tipo_pagamento), '') as tipo_pagamento, a.data_vencimento
    from ixc_apagar_vinculos vv
    join lancamentos l on l.id = vv.lancamento_id
    join ixc_apagar a on a.id = vv.ixc_apagar_id
    left join ixc_depara_contas dc on dc.banco_id = l.conta_id
    left join ixc_contas_bancarias cb on cb.id = dc.ixc_contas_id
    where vv.situacao = 'confirmado' and l.plano is not null
  ),
  sg_conta as (
    select distinct on (x.plano) x.plano, x.ixc_conta_id from (
      select p.plano, p.ixc_conta_id, count(*) as n from par p where p.ixc_conta_id is not null group by 1, 2) x
    order by x.plano, x.n desc, x.ixc_conta_id
  ),
  sg_forn as (
    select distinct on (x.plano) x.plano, x.ixc_fornecedor_id from (
      select p.plano, p.ixc_fornecedor_id, count(*) as n from par p where p.ixc_fornecedor_id is not null group by 1, 2) x
    order by x.plano, x.n desc, x.ixc_fornecedor_id
  ),
  -- a forma de pagamento mais usada do plano, fora o que saiu do caixa (que é dinheiro): uma
  -- para a conta mensal, outra para a avulsa (o link é boleto; o avulso do mesmo plano, cartão)
  sg_tipo as (
    select x.plano, (array_agg(x.tipo_pagamento order by x.n_mensal desc, x.n desc, x.tipo_pagamento))[1] as mensal,
           (array_agg(x.tipo_pagamento order by x.n - x.n_mensal desc, x.n desc, x.tipo_pagamento))[1] as avulsa
    from (select p.plano, p.tipo_pagamento, count(*) as n, count(*) filter (where p.mensal) as n_mensal
          from par p where p.tipo_pagamento is not null and not p.do_caixa group by 1, 2) x
    group by x.plano
  ),
  b as (
    select t.*, v.ixc_apagar_id, v.tipo as vinc_tipo, v.n_no_ixc,
           a.status as a_status, a.valor as a_valor, a.valor_aberto as a_aberto, a.valor_total_pago as a_pago,
           a.data_vencimento as a_venc, coalesce(a.removido_no_ixc, false) as a_removido,
           (coalesce(aj.ignorar, false) or (public.ixc_receber_eh_projecao(t.plano, t.conta_id, t.data) and not coalesce(aj.forcar, false))) as ignorar, coalesce(aj.forcar, false) as forcar,
           coalesce(aj.ixc_fornecedor_id, case when not coalesce(dp.varios_fornecedores, false) then dp.ixc_fornecedor_id end) as forn,
           coalesce(aj.ixc_conta_id, dp.ixc_conta_id) as conta,
           coalesce(aj.ixc_contas_id, dc.ixc_contas_id) as contas,
           coalesce(dp.varios_fornecedores, false) as varios,
           sc.ixc_conta_id as sg_conta, sf.ixc_fornecedor_id as sg_forn,
           cb.id_planejamento as razao, (cb.tipo_conta = 'C') as caixa,
           nullif(aj.tipo_pagamento, '') as tipo_escolhido,
           case when cb.tipo_conta = 'C' then 'Dinheiro' else coalesce(case when t.mensal then st.mensal else st.avulsa end, 'Transferencia') end as tipo_pag,
           env.ixc_criado, env.baixou_em, env.estornou_em, ub.baixa_ixc,
           -- o título que o MoviOne criou lá já não existe: dá para criar outro
           coalesce((select x.removido_no_ixc from ixc_apagar x where x.id = env.ixc_criado), false) as criado_saiu,
           -- a baixa do MoviOne segue valendo no IXC (nenhum estorno nosso depois dela)
           (env.baixou_em is not null and (env.estornou_em is null or env.estornou_em < env.baixou_em)) as baixa_viva,
           coalesce(env.estorno_falhou_em > env.baixou_em, false) as estorno_falhou,
           coalesce(t.estornado_em > env.baixou_em, false) as reabriu_aqui,
           -- o pagamento daqui não é mais o que foi mandado (texto com texto, do jeito que o
           -- servidor manda: um registro torto não derruba a fila nem gera aviso). A conta só
           -- entra se o título foi reaberto: mudar o de-para não mexe no que já foi pago
           coalesce(ub.baixa_data <> to_char(t.data_efetivacao, 'DD/MM/YYYY'), false)
             or coalesce(ub.baixa_valor <> replace(to_char(t.pago, 'FM999999999990.00'), '.', ','), false)
             or coalesce(t.estornado_em > env.baixou_em and ub.baixa_conta <> coalesce(aj.ixc_contas_id, dc.ixc_contas_id)::text, false) as pagamento_mudou,
           -- ao estornar uma parte de um título já quitado, o último pagamento (mandado pelo
           -- número do título) vira baixa parcial aqui, e continua valendo
           (env.baixou_em is not null and exists (select 1 from lancamentos f
              where f.parcial_de = t.id and f.tipo = 'pagar' and f.status = 'Pago' and not f.deletado and not coalesce(f.cancelado, false)
                and to_char(f.data_efetivacao, 'DD/MM/YYYY') = ub.baixa_data and replace(to_char(f.pago, 'FM999999999990.00'), '.', ',') = ub.baixa_valor
                and not exists (select 1 from ixc_pagar_envios x where x.lancamento_id = f.id and x.operacao = 'baixar' and x.situacao = 'enviado'))) as virou_parte,
           (cand.lanc_id is not null) as em_duvida,
           (t.data >= cfg.inicio_dia or t.created_at >= cfg.inicio) as novo,
           (t.data <= cfg.hoje + cfg.dias) as no_prazo,
           (t.data_efetivacao >= cfg.inicio_dia) as pago_depois,
           coalesce(um.foi_valor = to_char(t.valor, 'FM999999999990.00') and um.foi_venc = to_char(t.data, 'DD/MM/YYYY'), false) as igual_ao_mandado,
           -- título lançado lá à mão cujo valor de agora foi o MoviOne que pôs (conta paga com outro valor)
           coalesce(env.ixc_criado is distinct from v.ixc_apagar_id and um.foi_valor = to_char(a.valor, 'FM999999999990.00'), false) as valor_nosso
    from t
    cross join cfg
    left join v on v.lancamento_id = t.id
    left join ixc_apagar a on a.id = v.ixc_apagar_id
    left join ixc_pagar_ajustes aj on aj.lancamento_id = t.id
    left join ixc_depara_plano dp on dp.plano = t.plano
    left join ixc_depara_contas dc on dc.banco_id = t.conta_id
    left join ixc_contas_bancarias cb on cb.id = coalesce(aj.ixc_contas_id, dc.ixc_contas_id)
    left join sg_conta sc on sc.plano = t.plano
    left join sg_forn sf on sf.plano = t.plano
    left join sg_tipo st on st.plano = t.plano
    left join env on env.lancamento_id = t.id
    left join ub on ub.lancamento_id = t.id
    left join um on um.lancamento_id = t.id
    left join cand on cand.lanc_id = t.id
  ),
  -- os pagamentos que valem em cada título ligado: cada parte é um lançamento com parcial_de,
  -- e o último (ou único) pagamento fica no próprio título
  pag as (
    select b.id as titulo, f.id as pag_id, coalesce(f.pago, 0) as pago, f.data_efetivacao, f.conta_id, f.historico, false as ultimo,
           (f.data_efetivacao >= cfg.inicio_dia or f.created_at >= cfg.inicio) as novo
    from b
    cross join cfg
    join lancamentos f on f.parcial_de = b.id
    where b.ixc_apagar_id is not null and not b.apagado
      and f.tipo = 'pagar' and f.origem is distinct from 'ixc' and not f.deletado and f.status = 'Pago' and not coalesce(f.cancelado, false)
      and f.data_efetivacao is not null and coalesce(f.pago, 0) > 0
    union all
    select b.id, b.id, b.pago, b.data_efetivacao, b.conta_id, b.historico, true,
           coalesce(b.pago_depois, false)
           -- pago com data de antes do início, mas registrado depois dele (a auditoria diz quando)
           or (b.a_status in ('A', 'P') and exists (select 1 from auditoria au
                 where au.modulo = 'Contas a Pagar' and au.registro_id = b.id::text and au.acao = 'pagamento' and au.created_at >= cfg.inicio))
    from b
    cross join cfg
    where b.ixc_apagar_id is not null and not b.fora and b.status = 'Pago' and b.data_efetivacao is not null and b.pago > 0
  ),
  pg as (
    select p.*,
           -- a baixa deste pagamento já foi mandada e continua valendo
           coalesce(e.baixou_em is not null and (e.estornou_em is null or e.estornou_em < e.baixou_em)
                    and not (p.ultimo and (b.virou_parte or coalesce(b.estornado_em > e.baixou_em, false))), false) as mandada,
           (p.novo or coalesce(b.ixc_criado = b.ixc_apagar_id, false) or b.forcar) as pode
    from pag p
    join b on b.id = p.titulo
    left join env e on e.lancamento_id = p.pag_id
  ),
  -- o que o IXC tem pago além do que o MoviOne mandou foi baixado lá à mão (a_mao). Ele cobre
  -- os pagamentos mais antigos daqui, se a conta fecha centavo por centavo num deles; o que
  -- vem depois é o que falta mandar
  pf as (
    select x.*, coalesce(not x.mandada and x.acumulado > x.a_mao + 0.01, false) as falta,
           (abs(x.a_mao) <= 0.01 or coalesce(abs(x.acumulado - x.a_mao) <= 0.01, false)) as fecha
    from (
      select pg.*,
             round(b.a_pago - coalesce(sum(pg.pago) filter (where pg.mandada) over (partition by pg.titulo), 0), 2) as a_mao,
             case when not pg.mandada then round(sum(pg.pago) filter (where not pg.mandada)
               over (partition by pg.titulo order by pg.ultimo, pg.data_efetivacao, pg.pag_id), 2) end as acumulado
      from pg
      join b on b.id = pg.titulo
    ) x
  ),
  -- por título: quanto já se pagou aqui e quantos pagamentos faltam mandar
  soma as (
    select pf.titulo, sum(pf.pago) as pago_aqui, bool_or(not pf.ultimo) as em_partes, bool_or(pf.fecha) as bate, bool_or(pf.mandada) as alguma_mandada,
           count(*) filter (where pf.falta) as n_falta, count(*) filter (where pf.falta and not pf.pode) as n_antigos
    from pf group by pf.titulo
  ),
  -- a vez é do pagamento mais antigo que falta mandar; os seguintes vão um depois do outro
  vez as (
    select distinct on (x.titulo) x.titulo, x.pag_id, x.pago, x.data_efetivacao, x.conta_id, x.historico, x.ultimo,
           case when x.ultimo then b.contas else dc.ixc_contas_id end as contas,
           case when x.ultimo then b.razao else cb.id_planejamento end as razao,
           case when x.ultimo then b.caixa else cb.tipo_conta = 'C' end as caixa
    from pf x
    join b on b.id = x.titulo
    left join ixc_depara_contas dc on dc.banco_id = x.conta_id
    left join ixc_contas_bancarias cb on cb.id = dc.ixc_contas_id
    order by x.titulo, x.falta desc, x.pode desc, case when x.falta then x.ultimo else not x.ultimo end, x.data_efetivacao, x.pag_id
  ),
  -- a parte que o MoviOne mandou e que aqui foi estornada, apagada ou mudou (a mais recente).
  -- Quando o estorno fica para a tela do IXC (falhou, ou está desligado), a linha some assim
  -- que a conta dos dois lados fecha sem ela
  desfeita as (
    select distinct on (f.parcial_de) f.parcial_de as titulo, f.id as pag_id, u.baixa_ixc, f.historico,
           (f.deletado or coalesce(f.cancelado, false) or f.status <> 'Pago') as saiu,
           coalesce(e.estorno_falhou_em > e.baixou_em, false) as falhou
    from env e
    cross join cfg
    join lancamentos f on f.id = e.lancamento_id and f.parcial_de is not null
    join b on b.id = f.parcial_de and b.ixc_apagar_id is not null and b.a_status in ('F', 'P') and not b.a_removido
    left join ub u on u.lancamento_id = f.id
    left join soma s on s.titulo = b.id
    where e.baixou_em is not null and (e.estornou_em is null or e.estornou_em < e.baixou_em)
      and not ((coalesce(e.estorno_falhou_em > e.baixou_em, false) or not cfg.partes) and coalesce(s.bate, false))
      and (f.deletado or coalesce(f.cancelado, false) or f.status <> 'Pago'
           or coalesce(u.baixa_data <> to_char(f.data_efetivacao, 'DD/MM/YYYY'), false)
           or coalesce(u.baixa_valor <> replace(to_char(f.pago, 'FM999999999990.00'), '.', ','), false))
    order by f.parcial_de, e.baixou_em desc, f.id desc
  ),
  -- a equipe digitou no IXC uma conta que o MoviOne já tinha criado lá: mesmo valor, nome
  -- parecido, vencimento até 5 dias de diferença, lançada depois e sem par no MoviOne
  repetidas as (
    select distinct on (b.id) b.id as titulo, x.id as ixc_id, x.data_vencimento, x.obs
    from b
    join ixc_apagar x on x.id > b.ixc_apagar_id and abs(x.valor - b.a_valor) <= 0.01 and abs(x.data_vencimento - b.a_venc) <= 5
    where b.ixc_criado = b.ixc_apagar_id and not b.a_removido and b.a_status <> 'C' and not b.ignorar
      and x.status <> 'C' and not coalesce(x.removido_no_ixc, false) and coalesce(x.previsao, 'N') <> 'S'
      and coalesce(x.obs, '') !~ '\[MoviOne #\d+\]'
      and not exists (select 1 from ixc_apagar_vinculos vx where vx.ixc_apagar_id = x.id and (vx.situacao = 'confirmado' or vx.lancamento_id = b.id))
      and public.ixc_pagar_semelhanca(public.ixc_pagar_palavras(b.historico), public.ixc_pagar_palavras(x.obs)) >= 0.5
    order by b.id, x.id
  ),
  -- os títulos que iriam para o IXC agora
  vao as (
    select b.id, b.data, b.valor, b.plano, b.mensal, b.historico, coalesce(b.caixa, false) as do_caixa, b.tipo_escolhido
    from b
    where b.ixc_apagar_id is null and not b.fora and b.valor > 0 and not b.ignorar
      and (b.novo or b.forcar) and (b.no_prazo or b.forcar)
  ),
  -- a mesma conta já no IXC com outro valor (lista vazia, e não nula: nula quer dizer todos)
  parece as (
    select distinct on (p.lanc_id) p.lanc_id, p.ixc_id
    from public.ixc_pagar_parecidos((select desde from cfg), coalesce((select array_agg(vao.id) from vao), '{}'::bigint[])) p
    join vao on vao.id = p.lanc_id
    join ixc_apagar a on a.id = p.ixc_id
    order by p.lanc_id, public.ixc_pagar_parecido_ordem(vao.data, a.data_vencimento, p.nota, vao.valor, a.valor), p.ixc_id
  ),
  -- a forma de pagamento das contas de mesmo nome que a equipe já lançou no IXC (mensal com
  -- mensal, avulsa com avulsa). Acerta 95% das contas de setembro/2026 em diante; só pelo plano eram 82%
  vao_nome as materialized (
    select vao.id, vao.plano, vao.mensal,
           case when cardinality(public.ixc_pagar_palavras(vao.historico)) > 0 then public.ixc_pagar_palavras(vao.historico)
                else public.ixc_pagar_palavras(vao.plano) end as w
    from vao where not vao.do_caixa and vao.tipo_escolhido is null
  ),
  par_nome as materialized (
    select p.plano, p.mensal, p.tipo_pagamento, p.data_vencimento,
           case when cardinality(public.ixc_pagar_palavras(p.historico)) > 0 then public.ixc_pagar_palavras(p.historico)
                else public.ixc_pagar_palavras(p.plano) end as w
    from par p
    where p.tipo_pagamento is not null and not p.do_caixa and p.plano in (select vn.plano from vao_nome vn)
  ),
  tipo_nome as (
    select distinct on (z.id) z.id, z.tipo_pagamento from (
      select vn.id, pn.tipo_pagamento, count(*) as n, max(pn.data_vencimento) as ult
      from vao_nome vn
      join par_nome pn on pn.plano = vn.plano and pn.mensal = vn.mensal and public.ixc_pagar_semelhanca(vn.w, pn.w) >= 0.66
      group by 1, 2) z
    order by z.id, z.n desc, z.ult desc, z.tipo_pagamento
  ),
  ops as (
    -- criar: sem par no IXC
    select b.*, 'criar'::text as op,
      case when b.ignorar then 'ignorado'
           when b.ixc_criado is not null and not b.criado_saiu then 'manual'
           when b.acrescimo and not cfg.juros then 'manual'
           when b.em_duvida then 'pendente'
           when not b.novo and not b.forcar then 'antigo'
           -- (juros e multa têm o nome da conta principal, mas nunca são ela: não se pergunta)
           when pa.id is not null and not b.acrescimo then 'pendente'
           when b.plano is null or b.conta is null or b.forn is null or b.contas is null then 'pendente'
           else 'pronto' end as grp,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when b.ixc_criado is not null and not b.criado_saiu then 'já criado no IXC pelo MoviOne, mas sem vínculo: confira'
           when b.acrescimo and not cfg.juros then 'juros ou multa do pagamento: ainda não vai sozinho. Lance no IXC e marque “Já lancei no IXC”'
           when b.em_duvida then 'há um título parecido no IXC: resolva a dúvida na aba Títulos do mês'
           when not b.novo and not b.forcar then 'lançado antes do início do envio'
           when pa.id is not null and not b.acrescimo then 'parece a conta #' || pa.id || ' do IXC ('
             || coalesce(nullif(btrim(left(pa.obs, 40)), '') || ', ', '')
             || public.ixc_pagar_rs(pa.valor) || ', vence ' || to_char(pa.data_vencimento, 'DD/MM/YYYY') || '): é a mesma?'
           when b.plano is null then 'título sem plano de contas'
           when b.conta is null then 'confirme a conta contábil do plano (aba De-para)'
           when b.forn is null and b.varios then 'plano com vários fornecedores: escolha o fornecedor'
           when b.forn is null then 'confirme o fornecedor do plano (aba De-para)'
           when b.contas is null then 'banco sem par no IXC (aba Contas bancárias)'
           else case when b.status = 'Pago' then 'cria e já dá a baixa' else null end end as mot,
      false as da_parte
    from b
    cross join cfg
    left join parece on parece.lanc_id = b.id
    left join ixc_apagar pa on pa.id = parece.ixc_id
    where b.ixc_apagar_id is null and not b.fora and b.valor > 0 and (b.no_prazo or b.forcar)
    union all
    -- apagada lá: a conta tinha par no IXC, e alguém apagou o título dela. O MoviOne não cria de
    -- novo sozinho (pode ter sido de propósito), mas avisa: sem par, o pagamento daqui nunca iria.
    -- "Mandar de novo" desfaz o vínculo com o que não existe mais, e a conta volta a ser nova
    select b.*, 'criar', case when b.ignorar then 'ignorado' else 'pendente' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when b.status = 'Pago' then 'a conta foi apagada no IXC (era a #' || b.ixc_apagar_id || '), e o pagamento daqui não chegou lá: mande de novo'
           else 'a conta foi apagada no IXC (era a #' || b.ixc_apagar_id || '): se ainda vale, mande de novo; se não vale mais, cancele aqui' end,
      false
    from b
    where b.ixc_apagar_id is not null and b.a_removido and not b.fora and b.valor > 0
      and (b.status = 'A Pagar' or b.pago_depois) and (b.no_prazo or b.forcar)
    union all
    -- baixar: pago no MoviOne (tudo ou uma parte) e ainda não no IXC. O título que o próprio
    -- MoviOne criou nunca é "antigo": quem lançou já pago hoje com pagamento de ontem tem a baixa.
    -- Só vai o que explica a diferença entre o pago aqui e o pago lá, centavo por centavo.
    select b.*, 'baixar',
      case when b.ignorar then 'ignorado'
           when b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'manual'
           when s.n_falta = 0 then 'manual'
           when s.n_antigos = s.n_falta then 'antigo'
           when b.a_status = 'F' or not s.bate or s.n_antigos > 0 then 'manual'
           when not cfg.partes and (s.em_partes or not vz.ultimo) then 'manual'
           when not cfg.partes and abs(vz.pago - b.a_aberto) > 0.01 then 'manual'
           -- o IXC só deixa mudar o valor do título antes da primeira parte paga
           when b.a_pago > 0.01 and vz.ultimo and abs(vz.pago - b.a_aberto) > 0.01 then 'manual'
           when b.a_pago > 0.01 and not vz.ultimo and vz.pago > b.a_aberto - 0.005 then 'manual'
           when vz.contas is null or vz.razao is null then 'pendente'
           else 'pronto' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'vínculo em grupo: dê a baixa no IXC'
           when s.n_falta = 0 then 'a baixa que o MoviOne mandou foi estornada no IXC: estorne aqui também ou dê a baixa lá'
           when s.n_antigos = s.n_falta then 'pago antes do início do envio'
           when b.a_status = 'F' then 'já está fechado no IXC com ' || public.ixc_pagar_rs(b.a_pago) || ', e aqui foram pagos ' || public.ixc_pagar_rs(s.pago_aqui) || ': confira lá'
           when not s.bate or s.n_antigos > 0
             then 'pago aqui ' || public.ixc_pagar_rs(s.pago_aqui) || ' e no IXC ' || public.ixc_pagar_rs(b.a_pago) || ': não bate com o que falta mandar, confira e dê a baixa lá'
           when not cfg.partes and (s.em_partes or not vz.ultimo) then 'baixa parcial: dê a baixa no IXC'
             || case when s.n_falta > 1 then ' (são ' || s.n_falta || ' pagamentos deste título)' else '' end
           when not cfg.partes and abs(vz.pago - b.a_aberto) > 0.01 then 'valor pago diferente do aberto no IXC: dê a baixa no IXC'
           when b.a_pago > 0.01 and vz.ultimo and abs(vz.pago - b.a_aberto) > 0.01
             then 'o valor mudou depois de pago em parte, e o IXC não deixa mudar: dê esta baixa lá, com ' || case when vz.pago > b.a_aberto then 'acréscimo' else 'desconto' end
                  || ' de ' || public.ixc_pagar_rs(abs(vz.pago - b.a_aberto))
           when b.a_pago > 0.01 and not vz.ultimo and vz.pago > b.a_aberto - 0.005
             then 'esta parte passa do que está em aberto no IXC (' || public.ixc_pagar_rs(b.a_aberto) || '), e o IXC não deixa mudar o valor de título já pago em parte: confira e dê a baixa lá'
           when vz.contas is null then 'banco sem par no IXC (aba Contas bancárias)'
           when vz.razao is null then 'a conta do IXC ainda não tem a conta do razão: aguarde a próxima leitura'
           else nullif(concat_ws(' · ',
             case when not vz.ultimo then 'parte do título #' || b.id end,
             case when b.a_pago <= 0.01 and abs(case when vz.ultimo then vz.pago else b.valor end - b.a_valor) > 0.01
                  then 'antes, o valor no IXC passa de ' || public.ixc_pagar_rs(b.a_valor) || ' para '
                       || public.ixc_pagar_rs(case when vz.ultimo then vz.pago else b.valor end) end,
             case when s.n_falta > 1 then 'depois ' || case when s.n_falta = 2 then 'vai mais 1 pagamento' else 'vão mais ' || (s.n_falta - 1) || ' pagamentos' end || ' deste título' end), '') end,
      false
    from b
    cross join cfg
    join soma s on s.titulo = b.id
    join vez vz on vz.titulo = b.id
    where b.ixc_apagar_id is not null and not b.apagado and b.a_status in ('A', 'P', 'F') and not b.a_removido
      and s.pago_aqui - b.a_pago > 0.01
      -- com um estorno a fazer neste título, a baixa nova espera por ele
      and not exists (select 1 from desfeita d where d.titulo = b.id)
      and not (b.a_status = 'F' and b.baixa_viva and b.pagamento_mudou)
    union all
    -- estornar: pago no IXC, e aqui o título foi reaberto, apagado ou cancelado, ou o
    -- pagamento mudou depois da baixa. O MoviOne só desfaz a baixa que ele mesmo mandou.
    -- Desde 29/12/2026 vai sozinho no modo ativo, como o resto (pedido do administrador). O
    -- que não deu certo uma vez fica à mão: o servidor não insiste.
    select b.*, 'estornar',
      case when b.ignorar then 'ignorado'
           when not b.baixa_viva or b.estorno_falhou then 'manual'
           when (b.a_status <> 'F' or s.titulo is not null) and not cfg.partes then 'manual'
           when b.baixa_ixc is distinct from b.ixc_apagar_id or b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'manual'
           else 'pronto' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when not b.baixa_viva then 'baixa lançada no IXC à mão: estorne lá'
           when b.estorno_falhou then 'o estorno pelo MoviOne não deu certo: resolva no IXC'
           when (b.a_status <> 'F' or s.titulo is not null) and not cfg.partes then 'pago só em parte no IXC: estorne lá'
           when b.baixa_ixc is distinct from b.ixc_apagar_id or b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'o vínculo com o IXC mudou depois da baixa: estorne lá'
           when b.fora then 'apagado ou cancelado no MoviOne, mas segue pago no IXC'
           when b.status = 'Pago' then 'o pagamento mudou no MoviOne: estorna o antigo no IXC, e depois vai a baixa nova'
           else 'reaberto no MoviOne, mas segue pago no IXC' end,
      false
    from b
    cross join cfg
    left join soma s on s.titulo = b.id and s.em_partes
    where b.ixc_apagar_id is not null and b.a_status in ('F', 'P') and not b.a_removido
      -- reaberto aqui: só interessa se no IXC está pago mais do que as partes que valem aqui
      and ((not b.fora and b.status = 'A Pagar' and b.a_pago - coalesce(s.pago_aqui, 0) > 0.01
            and (b.estornado or (b.baixa_viva and not exists (select 1 from desfeita d where d.titulo = b.id))))
        or (b.fora and b.baixa_viva and not b.virou_parte)
        or (not b.fora and b.status = 'Pago' and b.data_efetivacao is not null and b.baixa_viva and b.pagamento_mudou and not b.virou_parte))
    union all
    -- estornar uma parte: o MoviOne mandou a baixa dela, e aqui ela foi estornada, apagada ou mudou
    select b.*, 'estornar',
      case when b.ignorar then 'ignorado'
           when d.falhou or not cfg.partes or d.baixa_ixc is distinct from b.ixc_apagar_id or b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'manual'
           else 'pronto' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when d.falhou then 'o estorno pelo MoviOne não deu certo: resolva no IXC'
           when d.baixa_ixc is distinct from b.ixc_apagar_id or b.vinc_tipo = 'grupo' or b.n_no_ixc > 1 then 'o vínculo com o IXC mudou depois da baixa: estorne lá'
           when not cfg.partes then 'parte estornada no MoviOne, mas segue paga no IXC: estorne lá'
           when d.saiu then 'parte do título #' || b.id || ' estornada no MoviOne, mas segue paga no IXC'
           else 'parte do título #' || b.id || ': o pagamento mudou no MoviOne; estorna o antigo no IXC, e depois vai a baixa nova' end,
      true
    from b
    cross join cfg
    join desfeita d on d.titulo = b.id
    union all
    -- pago a mais no IXC: a parte estornada aqui que lá foi baixada à mão, ou a parte que o
    -- MoviOne mandou e alguém deu a baixa lá de novo. Quem lançou lá estorna lá
    select b.*, 'estornar', case when b.ignorar then 'ignorado' else 'manual' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when coalesce(s.alguma_mandada, false) then 'o IXC tem ' || public.ixc_pagar_rs(b.a_pago - s.pago_aqui)
                || ' a mais de pagamento do que aqui: se alguém deu a baixa lá também, estorne lá a repetida'
           else 'parte estornada no MoviOne, mas o IXC segue com ' || public.ixc_pagar_rs(b.a_pago - coalesce(s.pago_aqui, 0))
                || ' a mais de pagamento (baixa lançada lá à mão): estorne lá' end,
      false
    from b
    cross join cfg
    left join soma s on s.titulo = b.id
    where b.ixc_apagar_id is not null and not b.apagado and b.a_status in ('F', 'P') and not b.a_removido
      and b.vinc_tipo <> 'grupo' and b.n_no_ixc <= 1 and not b.baixa_viva and not (b.status = 'A Pagar' and b.estornado)
      and b.a_pago - coalesce(s.pago_aqui, 0) > 0.01
      and (coalesce(s.alguma_mandada, false)
           or exists (select 1 from lancamentos f where f.parcial_de = b.id and f.tipo = 'pagar' and f.estornado and f.estornado_em >= cfg.inicio))
      and not exists (select 1 from desfeita d where d.titulo = b.id)
    union all
    -- cancelar: cancelado/apagado no MoviOne, ainda aberto no IXC
    select b.*, 'cancelar',
      case when b.ixc_criado = b.ixc_apagar_id and b.a_pago = 0 then 'pronto' else 'manual' end,
      case when b.ixc_criado = b.ixc_apagar_id and b.a_pago = 0 then 'tira do IXC o título que o MoviOne criou'
           else 'título lançado no IXC à mão: cancele lá' end,
      false
    from b
    where b.ixc_apagar_id is not null and b.fora and b.a_status = 'A' and not b.a_removido
      and not exists (select 1 from soma s where s.titulo = b.id and s.pago_aqui - b.a_pago > 0.01)
    union all
    -- pago em partes, e o resto foi cancelado aqui: no IXC, o resto se cancela na tela dele
    select b.*, 'cancelar', case when b.ignorar then 'ignorado' else 'manual' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           else 'o resto foi cancelado no MoviOne: cancele no IXC os ' || public.ixc_pagar_rs(b.a_aberto) || ' que ficaram em aberto' end,
      false
    from b
    cross join cfg
    where b.ixc_apagar_id is not null and b.fora and not b.apagado and b.a_status = 'P' and b.a_aberto > 0.01 and not b.a_removido
      and b.cancelado_em >= cfg.inicio
      and not exists (select 1 from soma s where s.titulo = b.id and s.pago_aqui - b.a_pago > 0.01)
    union all
    -- editar: mudou no MoviOne depois de criado no IXC. Só o título que o MoviOne criou (o que a
    -- equipe lançou lá à mão pode ter outro vencimento de propósito; nele, só o valor que o
    -- próprio MoviOne tinha mudado) e ainda sem parte paga (com
    -- parte paga o IXC não deixa mudar: a diferença se acerta na última baixa)
    select b.*, 'editar',
      case when b.ignorar then 'ignorado' when cfg.partes and not b.igual_ao_mandado then 'pronto' else 'manual' end,
      case when b.ignorar then 'marcado para não mandar ao IXC'
           when b.igual_ao_mandado then 'mudou no IXC, e não aqui (' || concat_ws(' e ',
             case when abs(b.valor - b.a_valor) > 0.01 then 'valor ' || public.ixc_pagar_rs(b.a_valor) || ' lá, ' || public.ixc_pagar_rs(b.valor) || ' aqui' end,
             case when b.data <> b.a_venc then 'vencimento ' || to_char(b.a_venc, 'DD/MM/YYYY') || ' lá, ' || to_char(b.data, 'DD/MM/YYYY') || ' aqui' end)
             || '): acerte num dos dois lados'
           when cfg.partes then 'mudou no MoviOne: ' || concat_ws(' e ',
             case when abs(b.valor - b.a_valor) > 0.01 then 'valor de ' || public.ixc_pagar_rs(b.a_valor) || ' para ' || public.ixc_pagar_rs(b.valor) end,
             case when b.data <> b.a_venc and not b.valor_nosso then 'vencimento de ' || to_char(b.a_venc, 'DD/MM/YYYY') || ' para ' || to_char(b.data, 'DD/MM/YYYY') end)
           else 'valor ou vencimento mudou no MoviOne depois de criado no IXC: ajuste lá' end,
      false
    from b
    cross join cfg
    where b.ixc_apagar_id is not null and not b.fora and b.status = 'A Pagar' and b.a_status = 'A' and not b.a_removido
      and ((b.ixc_criado = b.ixc_apagar_id and (abs(b.valor - b.a_valor) > 0.01 or b.data <> b.a_venc))
        -- a baixa com outro valor mudou o valor lá e depois foi estornada: ele volta a ser o da conta
        or (b.valor_nosso and abs(b.valor - b.a_valor) > 0.01))
    union all
    -- repetida: aviso para a equipe apagar no IXC a que foi digitada à mão
    select b.*, 'repetida', 'manual',
      'parece digitada também no IXC: #' || r.ixc_id || ' (' || coalesce(nullif(btrim(left(r.obs, 40)), '') || ', ', '') || 'vence ' || to_char(r.data_vencimento, 'DD/MM/YYYY')
        || '). Se for a mesma conta, exclua lá a #' || r.ixc_id || '; a #' || b.ixc_apagar_id || ' é a que o MoviOne criou', false
    from b
    join repetidas r on r.titulo = b.id
  )
  select coalesce(vz.pag_id, d.pag_id, o.id), o.op,
         case when fa.lancamento_id is not null then 'falhou' else o.grp end,
         case when fa.lancamento_id is not null
              then 'não foi ao IXC' || case when fa.n > 1 then ' em ' || fa.n || ' tentativas' else '' end || ': ' || coalesce(fa.erro, 'sem detalhe')
              else o.mot end,
         o.ixc_apagar_id,
         -- "Pago" na baixa quer dizer que este pagamento fecha o título; a parte deixa em aberto
         o.data, case when vz.titulo is null then o.status when vz.ultimo then 'Pago' else 'A Pagar' end,
         case when vz.titulo is not null and vz.ultimo then (select s.pago_aqui from soma s where s.titulo = o.id) else o.valor end,
         coalesce(vz.pago, o.pago), coalesce(vz.data_efetivacao, o.data_efetivacao), o.plano, coalesce(vz.historico, d.historico, o.historico),
         coalesce(vz.conta_id, o.conta_id), o.created_at,
         o.forn, o.conta, case when vz.titulo is null then o.contas else vz.contas end, case when vz.titulo is null then o.razao else vz.razao end,
         coalesce(case when vz.titulo is null then o.caixa else vz.caixa end, false),
         coalesce(o.tipo_escolhido, tn.tipo_pagamento, o.tipo_pag), o.sg_conta, o.sg_forn, o.varios,
         o.a_status, o.a_valor, o.a_aberto, o.a_venc
  from ops o
  cross join cfg
  left join tipo_nome tn on tn.id = o.id
  left join vez vz on o.op = 'baixar' and vz.titulo = o.id
  left join desfeita d on o.da_parte and d.titulo = o.id
  left join falhas fa on fa.lancamento_id = coalesce(vz.pag_id, d.pag_id, o.id) and fa.operacao = o.op and o.grp = 'pronto' and (fa.parar or fa.n >= 3)
  -- começando do zero, o que é de antes da data combinada e não vai ao IXC sai da lista
  where cfg.conta_desde is null or o.data >= cfg.conta_desde or o.grp not in ('antigo', 'ignorado')
  order by case when fa.lancamento_id is not null then 0 else case o.grp when 'pronto' then 1 when 'pendente' then 2 when 'manual' then 3 when 'antigo' then 4 else 5 end end,
           o.data, o.id
$$;

-- ======================= parte 10: painel e escolhas =========================
-- O que a aba "Envio ao IXC" mostra: configuração, a fila e os últimos envios.
create or replace function public.ixc_pagar_envio_painel()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_res jsonb;
begin
  if not public.ixc_pagar_pode_ler() then
    raise exception 'Seu usuário não pode ver o contas a pagar' using errcode = '42501';
  end if;
  with it as materialized (select * from public.ixc_pagar_envio_itens(null)),
  -- a pergunta "é a mesma?": as contas do IXC de mesmo nome (até 3 por título)
  pc3 as (
    select p.lanc_id, a.id, a.valor, a.valor_total_pago, a.status, a.data_vencimento, a.obs,
           row_number() over (partition by p.lanc_id order by
             public.ixc_pagar_parecido_ordem(it.data, a.data_vencimento, p.nota, it.valor, a.valor), a.id) as n
    from public.ixc_pagar_parecidos(
           coalesce((select c.pagar_desde from ixc_sync_config c where c.id = 1), date '2026-01-01'),
           coalesce((select array_agg(it.lancamento_id) from it
                     where it.operacao = 'criar' and it.grupo = 'pendente' and it.motivo like 'parece a conta #%'), '{}'::bigint[])) p
    join it on it.lancamento_id = p.lanc_id and it.operacao = 'criar'
    join ixc_apagar a on a.id = p.ixc_id
  )
  select jsonb_build_object(
    'config', (select jsonb_build_object('modo', c.pagar_modo, 'desde', c.pagar_envio_desde, 'dias', c.pagar_envio_dias,
                 'lote', c.pagar_envio_lote, 'em', c.pagar_envio_em, 'resultado', c.pagar_envio_resultado, 'partes', c.pagar_partes, 'juros', c.pagar_juros, 'conta_desde', c.pagar_conta_desde)
               from ixc_sync_config c where c.id = 1),
    'pode_editar', public.ixc_pagar_pode_editar(),
    'itens', coalesce((
      select jsonb_agg(jsonb_build_object(
        'lanc', i.lancamento_id, 'op', i.operacao, 'grupo', i.grupo, 'motivo', i.motivo, 'ixc', i.ixc_apagar_id,
        'venc', i.data, 'status', i.status, 'valor', i.valor, 'pago', i.pago, 'pago_em', i.data_efetivacao,
        'plano', i.plano, 'hist', left(i.historico, 160), 'banco', bc.nome,
        'forn', i.ixc_fornecedor_id, 'forn_nome', coalesce(nullif(f.fantasia, ''), f.razao),
        'conta', i.ixc_conta_id, 'conta_nome', pc.descricao,
        'contas', i.ixc_contas_id, 'contas_nome', cb.descricao, 'razao', i.ixc_contas_razao, 'caixa', i.ixc_contas_caixa,
        'tipo_pag', i.tipo_pagamento, 'sug_conta', i.sug_conta_id, 'sug_conta_nome', sc.descricao,
        'sug_forn', i.sug_fornecedor_id, 'sug_forn_nome', coalesce(nullif(sf.fantasia, ''), sf.razao), 'varios', i.varios_fornecedores,
        'ixc_status', i.ixc_status, 'ixc_valor', i.ixc_valor, 'ixc_aberto', i.ixc_aberto, 'ixc_venc', i.ixc_vencimento,
        'parte_de', (select l.parcial_de from lancamentos l where l.id = i.lancamento_id),
        'repetida', case when i.operacao = 'repetida' then substring(i.motivo from '#(\d+)')::bigint end,
        -- no estorno, o valor da baixa que será desfeita (a que o MoviOne mandou por último), ou o
        -- que está pago a mais no IXC (está no texto do motivo)
        'desfaz', case when i.operacao = 'estornar' then coalesce(
                    replace(replace(substring(i.motivo from 'R\$ ([\d.]+,\d{2}) a mais'), '.', ''), ',', '.')::numeric, (
                    select replace(substring(e.pedido->>'debito' from '^\d+,\d{2}$'), ',', '.')::numeric from ixc_pagar_envios e
                    where e.lancamento_id = i.lancamento_id and e.operacao = 'baixar' and e.situacao = 'enviado'
                    order by e.criado_em desc, e.id desc limit 1)) end,
        'parecidos', (select jsonb_agg(jsonb_build_object('id', x.id, 'valor', x.valor, 'pago', x.valor_total_pago, 'status', x.status,
                               'venc', x.data_vencimento, 'obs', left(coalesce(x.obs, ''), 90)) order by x.n)
                      from pc3 x where x.lanc_id = i.lancamento_id and i.operacao = 'criar' and x.n <= 3)))
      from it i
      left join bancos bc on bc.id = i.banco_id
      left join ixc_fornecedores f on f.id = i.ixc_fornecedor_id
      left join ixc_plano_contas pc on pc.id = i.ixc_conta_id
      left join ixc_contas_bancarias cb on cb.id = i.ixc_contas_id
      left join ixc_plano_contas sc on sc.id = i.sug_conta_id
      left join ixc_fornecedores sf on sf.id = i.sug_fornecedor_id), '[]'::jsonb),
    'envios', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'lanc', e.lancamento_id, 'op', e.operacao, 'ixc', e.ixc_apagar_id,
               'situacao', e.situacao, 'modo', e.modo, 'erro', e.erro, 'por', e.feito_por, 'em', e.criado_em,
               'aviso', e.resposta->>'aviso') order by e.criado_em desc)
      from (select * from ixc_pagar_envios order by criado_em desc limit 60) e), '[]'::jsonb),
    'fornecedores', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'nome', coalesce(nullif(f.fantasia, ''), f.razao), 'ativo', f.ativo)
                     order by coalesce(nullif(f.fantasia, ''), f.razao)) from ixc_fornecedores f), '[]'::jsonb)
  ) into v_res;
  return v_res;
end $$;

-- Escolhas por título (fornecedor, contas, forma de pagamento, não mandar,
-- mandar mesmo assim). Campo ausente no JSON fica como está; null limpa.
create or replace function public.ixc_pagar_envio_ajustar(p_lancamento bigint, p_campos jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_quem text;
  v_c jsonb := coalesce(p_campos, '{}'::jsonb);
  v_forn bigint; v_conta bigint; v_contas bigint;
  -- na fila, a linha pode ser de uma parte paga: a escolha vale para o título dela
  v_lanc bigint := coalesce((select l.parcial_de from lancamentos l where l.id = p_lancamento), p_lancamento);
begin
  if not public.ixc_pagar_pode_editar() then
    raise exception 'Seu usuário não pode alterar o contas a pagar' using errcode = '42501';
  end if;
  if not exists (select 1 from lancamentos where id = v_lanc and tipo = 'pagar' and parcial_de is null) then
    raise exception 'Título do MoviOne não encontrado';
  end if;
  select coalesce(nullif(p.nome, ''), p.email) into v_quem from perfis p where p.id = auth.uid();
  v_quem := coalesce(v_quem, 'servidor');
  v_forn := nullif(v_c->>'ixc_fornecedor_id', '')::bigint;
  v_conta := nullif(v_c->>'ixc_conta_id', '')::bigint;
  v_contas := nullif(v_c->>'ixc_contas_id', '')::bigint;
  if v_forn is not null and not exists (select 1 from ixc_fornecedores where id = v_forn) then raise exception 'Fornecedor do IXC não encontrado'; end if;
  if v_conta is not null and not exists (select 1 from ixc_plano_contas where id = v_conta) then raise exception 'Conta contábil do IXC não encontrada'; end if;
  if v_contas is not null and not exists (select 1 from ixc_contas_bancarias where id = v_contas) then raise exception 'Conta de pagamento do IXC não encontrada'; end if;
  if length(coalesce(v_c->>'tipo_pagamento', '')) > 30 then raise exception 'Forma de pagamento inválida'; end if;

  insert into ixc_pagar_ajustes (lancamento_id, atualizado_em, atualizado_por) values (v_lanc, now(), v_quem)
  on conflict (lancamento_id) do nothing;
  update ixc_pagar_ajustes a set
    ixc_fornecedor_id = case when v_c ? 'ixc_fornecedor_id' then v_forn else a.ixc_fornecedor_id end,
    ixc_conta_id = case when v_c ? 'ixc_conta_id' then v_conta else a.ixc_conta_id end,
    ixc_contas_id = case when v_c ? 'ixc_contas_id' then v_contas else a.ixc_contas_id end,
    tipo_pagamento = case when v_c ? 'tipo_pagamento' then nullif(btrim(v_c->>'tipo_pagamento'), '') else a.tipo_pagamento end,
    ignorar = case when v_c ? 'ignorar' then coalesce((v_c->>'ignorar')::boolean, false) else a.ignorar end,
    forcar = case when v_c ? 'forcar' then coalesce((v_c->>'forcar')::boolean, false) else a.forcar end,
    atualizado_em = now(), atualizado_por = v_quem
  where a.lancamento_id = v_lanc;
  return jsonb_build_object('ok', true);
end $$;

-- Registro dos testes no IXC de verdade, passo a passo: em 22/12/2026, a tentativa de
-- estorno no título 9467 e o ciclo de um título de R$ 1,00 (criar, pagar, estornar e
-- excluir); em 23/12/2026, o pagamento em partes (título 9480: mudar valor e vencimento,
-- três pagamentos, três estornos e excluir; com parte paga, o IXC recusou mudar o valor).
-- A ação que gravava aqui já saiu do servidor; a tabela fica como prova.
create table if not exists public.ixc_pagar_testes (
  passo         text primary key,
  em            timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  estado        jsonb not null default '{}'::jsonb
);
alter table public.ixc_pagar_testes enable row level security;
revoke all on public.ixc_pagar_testes from anon, authenticated;
