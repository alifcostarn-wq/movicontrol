-- ============================================================================
-- MoviTalk › Chat Interno — grupos, não lidos e status online
-- ----------------------------------------------------------------------------
-- Rodar uma vez no SQL Editor do Supabase. Pode rodar de novo: não duplica nada
-- e não apaga nenhuma mensagem.
--
-- O chat interno já existia (atend_chat_interno: canal do setor OU conversa
-- direta). Aqui entram as três coisas que faltavam para ele ser um bate-papo
-- de equipe de verdade:
--   1. GRUPOS        — a mensagem ganha um terceiro destino (grupo_id), e só
--                      quem participa do grupo enxerga. A regra fica na RLS,
--                      então vale também para o tempo real.
--   2. NÃO LIDOS     — até qual mensagem cada pessoa leu em cada conversa.
--   3. STATUS ONLINE — o painel aberto manda um pulso a cada 30s.
--
-- Sem este script o chat continua funcionando (canais e conversa direta), só
-- sem grupos, sem contador de não lidas e sem bolinha de online.
-- ============================================================================

-- 1) GRUPOS ------------------------------------------------------------------
create table if not exists public.atend_chat_grupos (
  id         bigint generated always as identity primary key,
  nome       text not null check (char_length(btrim(nome)) between 1 and 60),
  criado_por uuid references public.perfis(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.atend_chat_grupo_membros (
  grupo_id  bigint not null references public.atend_chat_grupos(id) on delete cascade,
  user_id   uuid   not null references public.perfis(id) on delete cascade,
  entrou_em timestamptz not null default now(),
  primary key (grupo_id, user_id)
);
create index if not exists atend_chat_grupo_membros_user_idx
  on public.atend_chat_grupo_membros (user_id);

alter table public.atend_chat_interno
  add column if not exists grupo_id bigint references public.atend_chat_grupos(id) on delete cascade;
alter table public.atend_chat_agendado
  add column if not exists grupo_id bigint references public.atend_chat_grupos(id) on delete cascade;

create index if not exists atend_chat_grupo_idx
  on public.atend_chat_interno (grupo_id, id desc) where grupo_id is not null;
create index if not exists atend_chat_agendado_grupo_idx
  on public.atend_chat_agendado (grupo_id) where grupo_id is not null;

-- a regra era "canal OU conversa direta"; agora o grupo também é um destino
alter table public.atend_chat_interno  drop constraint if exists atend_chat_interno_check;
alter table public.atend_chat_interno  drop constraint if exists atend_chat_interno_destino;
alter table public.atend_chat_interno  add  constraint atend_chat_interno_destino
  check (canal is not null or dm_para is not null or grupo_id is not null);
alter table public.atend_chat_agendado drop constraint if exists atend_chat_agendado_destino;
alter table public.atend_chat_agendado add  constraint atend_chat_agendado_destino
  check (canal is not null or dm_para is not null or grupo_id is not null);

-- 2) NÃO LIDOS ---------------------------------------------------------------
-- chave = 'canal:<nome>' | 'dm:<id do colega>' | 'grupo:<id>' | '*'
-- '*' é a linha de base: tudo o que já existia quando a pessoa abriu o chat
-- novo pela primeira vez conta como lido (senão o histórico inteiro nasceria
-- como "não lido").
create table if not exists public.atend_chat_leitura (
  user_id  uuid   not null references public.perfis(id) on delete cascade,
  chave    text   not null,
  lido_ate bigint not null default 0,
  lido_em  timestamptz not null default now(),
  primary key (user_id, chave)
);

-- 3) STATUS ONLINE -----------------------------------------------------------
create table if not exists public.atend_chat_presenca (
  user_id  uuid primary key references public.perfis(id) on delete cascade,
  visto_em timestamptz not null default now(),
  estado   text not null default 'online' check (estado in ('online','ausente','offline'))
);

-- FUNÇÕES --------------------------------------------------------------------
-- participa do grupo? (security definer: a política da própria tabela de
-- participantes usa esta função, e sem isso ela chamaria a si mesma)
create or replace function public.atend_chat_membro(p_grupo bigint)
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select exists(
    select 1 from atend_chat_grupo_membros
    where grupo_id = p_grupo and user_id = auth.uid()
  )
$$;

-- O pulso: marca "estou aqui" e devolve como está a equipe inteira, numa ida só
-- ao banco. `segundos` é contado pelo relógio do banco: o do computador de
-- cada um pode estar errado, e a comparação sairia torta.
-- p_estado = 'offline': a pessoa saiu ou fechou o painel — some na hora, sem
-- esperar o pulso vencer.
create or replace function public.atend_chat_pulso(p_estado text default 'online')
returns table(user_id uuid, estado text, segundos integer)
language plpgsql security definer
set search_path to 'public'
as $$
declare v_estado text := case when p_estado in ('online','ausente','offline') then p_estado else 'online' end;
begin
  if auth.uid() is null or not atend_liberado() then return; end if;
  insert into atend_chat_presenca as pr (user_id, visto_em, estado)
  values (auth.uid(), now(), v_estado)
  on conflict on constraint atend_chat_presenca_pkey
  do update set visto_em = now(), estado = v_estado;
  return query
    select pr.user_id, pr.estado, extract(epoch from now() - pr.visto_em)::integer
    from atend_chat_presenca pr;
end
$$;

-- Marca como lido até a mensagem `p_ate` (só avança, nunca volta: duas abas
-- abertas não desmarcam o que a outra já leu).
create or replace function public.atend_chat_marcar_lido(p_chave text, p_ate bigint)
returns void
language plpgsql security definer
set search_path to 'public'
as $$
begin
  if auth.uid() is null or not atend_liberado() then return; end if;
  if p_chave is null or p_chave !~ '^(canal:.{1,60}|dm:[0-9a-f-]{36}|grupo:[0-9]+)$' then return; end if;
  insert into atend_chat_leitura as l (user_id, chave, lido_ate, lido_em)
  values (auth.uid(), p_chave, greatest(coalesce(p_ate, 0), 0), now())
  on conflict on constraint atend_chat_leitura_pkey
  do update set lido_ate = greatest(l.lido_ate, excluded.lido_ate), lido_em = now();
end
$$;

-- O resumo da barra lateral, numa consulta só: a última mensagem e quantas
-- faltam ler em cada conversa que a pessoa enxerga. Na primeira vez grava a
-- linha de base ('*'), por isso é volatile.
--   nao_lidas         — mensagens de colegas (é o número que aparece)
--   nao_lidas_sistema — avisos automáticos (fila, entrada no grupo): só um ponto
--   lido_pelo_outro   — conversa direta: até onde o colega leu (o "visto ✓✓")
create or replace function public.atend_chat_resumo()
returns table(chave text, ultimo_id bigint, ultimo_texto text, ultimo_tipo text,
              ultimo_autor uuid, ultimo_em timestamptz, nao_lidas integer,
              nao_lidas_sistema integer, lido_ate bigint, lido_pelo_outro bigint)
language plpgsql security definer
set search_path to 'public'
as $$
declare v_eu uuid := auth.uid();
begin
  if v_eu is null or not atend_liberado() then return; end if;
  insert into atend_chat_leitura (user_id, chave, lido_ate)
  select v_eu, '*', coalesce(max(id), 0) from atend_chat_interno
  on conflict on constraint atend_chat_leitura_pkey do nothing;

  return query
  with base as (
    select coalesce((select l.lido_ate from atend_chat_leitura l
                     where l.user_id = v_eu and l.chave = '*'), 0) as ate
  ),
  meus_grupos as (
    select m.grupo_id from atend_chat_grupo_membros m where m.user_id = v_eu
  ),
  msgs as (
    select m.id, m.texto, m.tipo, m.autor_id, m.created_at,
      case
        when m.grupo_id is not null then 'grupo:' || m.grupo_id
        when m.canal    is not null then 'canal:' || m.canal
        when m.autor_id = v_eu      then 'dm:' || m.dm_para
        else 'dm:' || m.autor_id
      end as ch
    from atend_chat_interno m
    where (m.grupo_id is not null and m.grupo_id in (select g.grupo_id from meus_grupos g))
       or (m.grupo_id is null and m.canal is not null)
       or (m.grupo_id is null and m.canal is null and (m.dm_para = v_eu or m.autor_id = v_eu))
  ),
  ultima as (
    select distinct on (x.ch) x.ch, x.id, x.texto, x.tipo, x.autor_id, x.created_at
    from msgs x where x.ch is not null
    order by x.ch, x.id desc
  ),
  chaves as (
    select u.ch from ultima u
    union
    select 'grupo:' || g.grupo_id from meus_grupos g
  ),
  lido as (
    select c.ch, coalesce(l.lido_ate, (select ate from base)) as ate
    from chaves c
    left join atend_chat_leitura l on l.user_id = v_eu and l.chave = c.ch
  ),
  conta as (
    select x.ch,
      count(*) filter (where x.autor_id is not null and x.tipo not in ('fila','fila_super','sistema'))::integer as humanas,
      count(*) filter (where x.autor_id is null or x.tipo in ('fila','fila_super','sistema'))::integer as sistema
    from msgs x join lido d on d.ch = x.ch
    where x.id > d.ate and x.autor_id is distinct from v_eu
    group by x.ch
  )
  select d.ch, u.id, u.texto, u.tipo, u.autor_id, u.created_at,
    coalesce(k.humanas, 0), coalesce(k.sistema, 0), d.ate,
    case when d.ch like 'dm:%' then (
      select lo.lido_ate from atend_chat_leitura lo
      where lo.user_id::text = substr(d.ch, 4) and lo.chave = 'dm:' || v_eu::text
    ) end
  from lido d
  left join ultima u on u.ch = d.ch
  left join conta  k on k.ch = d.ch;
end
$$;

revoke all on function public.atend_chat_membro(bigint)            from public, anon;
revoke all on function public.atend_chat_pulso(text)               from public, anon;
revoke all on function public.atend_chat_marcar_lido(text, bigint) from public, anon;
revoke all on function public.atend_chat_resumo()                  from public, anon;
grant execute on function public.atend_chat_membro(bigint)            to authenticated, service_role;
grant execute on function public.atend_chat_pulso(text)               to authenticated, service_role;
grant execute on function public.atend_chat_marcar_lido(text, bigint) to authenticated, service_role;
grant execute on function public.atend_chat_resumo()                  to authenticated, service_role;

-- RLS ------------------------------------------------------------------------
-- Grupos e participantes são gravados pelo servidor (/api/atendimento, com a
-- chave de serviço). Leitura e presença, pelas funções acima. O navegador só
-- LÊ as tabelas — e é essa leitura que o tempo real respeita.
alter table public.atend_chat_grupos        enable row level security;
alter table public.atend_chat_grupo_membros enable row level security;
alter table public.atend_chat_leitura       enable row level security;
alter table public.atend_chat_presenca      enable row level security;

drop policy if exists atend_chat_grupos_sel on public.atend_chat_grupos;
create policy atend_chat_grupos_sel on public.atend_chat_grupos
  for select to authenticated
  using (atend_liberado() and atend_chat_membro(id));

drop policy if exists atend_chat_grupo_membros_sel on public.atend_chat_grupo_membros;
create policy atend_chat_grupo_membros_sel on public.atend_chat_grupo_membros
  for select to authenticated
  using (atend_liberado() and atend_chat_membro(grupo_id));

-- a minha leitura (o contador acompanha em outro aparelho) e a do colega sobre
-- a conversa direta comigo (é o "visto ✓✓")
drop policy if exists atend_chat_leitura_sel on public.atend_chat_leitura;
create policy atend_chat_leitura_sel on public.atend_chat_leitura
  for select to authenticated
  using (atend_liberado() and (user_id = auth.uid() or chave = 'dm:' || auth.uid()::text));

drop policy if exists atend_chat_presenca_sel on public.atend_chat_presenca;
create policy atend_chat_presenca_sel on public.atend_chat_presenca
  for select to authenticated
  using (atend_liberado());

-- mensagens: canal e conversa direta seguem como eram; a de grupo, só para
-- quem participa
alter policy atend_chat_sel on public.atend_chat_interno
  using (
    atend_liberado() and (
      case when grupo_id is not null then atend_chat_membro(grupo_id)
           else (dm_para is null or dm_para = auth.uid() or autor_id = auth.uid())
      end
    )
  );
alter policy atend_chat_ins on public.atend_chat_interno
  with check (
    atend_liberado() and autor_id = auth.uid()
    and (grupo_id is null or atend_chat_membro(grupo_id))
  );

-- TEMPO REAL -----------------------------------------------------------------
-- atend_chat_interno já estava publicada. Entram: os grupos (criou, renomeou,
-- entrou ou saiu alguém) e a leitura (contador e "visto").
do $$
declare t text;
begin
  foreach t in array array['atend_chat_grupos','atend_chat_grupo_membros','atend_chat_leitura'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end
$$;

-- RESPONDER CITANDO (12/2026) -------------------------------------------------
-- A mensagem pode citar outra da mesma conversa (o servidor confere). Se a
-- citada some, a resposta fica, só sem a citação. Já aplicado no Supabase.
alter table public.atend_chat_interno
  add column if not exists responde_a bigint references public.atend_chat_interno(id) on delete set null;
comment on column public.atend_chat_interno.responde_a is
  'Mensagem citada ao responder (mesma conversa; conferido em /api/atendimento chat.enviar).';
