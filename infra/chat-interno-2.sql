-- ============================================================================
-- MoviTalk › Chat Interno 2 e moviTec › Conversa com a central dentro da OS
-- ----------------------------------------------------------------------------
-- Aplicado em 30/12/2026. Pode rodar de novo. Não apaga nenhuma mensagem.
--
--   1. CONVERSA DA OS  — a mensagem ganha mais um destino (os_id). O técnico da
--      OS lê e escreve pelo moviTec; a central lê e escreve pelo MoviTalk.
--      A regra de quem vê fica na RLS e vale também para o tempo real.
--   2. ARQUIVOS        — bucket privado "chat-interno". Quem vê a mensagem abre
--      o arquivo dela; ninguém mais. Depois de 90 dias o arquivo sai.
--   3. REAGIR, FIXAR, EDITAR, APAGAR, ENCAMINHAR
--   4. LEMBRETE NA HORA e mensagens programadas entregues pelo próprio banco,
--      minuto a minuto (antes dependiam da varredura do servidor).
-- ============================================================================

-- 1) COLUNAS NOVAS ------------------------------------------------------------
alter table public.atend_chat_interno
  add column if not exists os_id       bigint references public.campo_os(id) on delete cascade,
  add column if not exists chave_envio uuid,
  add column if not exists escrita_em  timestamptz,
  add column if not exists anexo       jsonb,
  add column if not exists reacoes     jsonb,
  add column if not exists editada_em  timestamptz,
  add column if not exists apagada_em  timestamptz,
  add column if not exists encaminhada boolean not null default false,
  add column if not exists fixada_em   timestamptz,
  add column if not exists fixada_por  uuid,
  add column if not exists ref         jsonb;
comment on column public.atend_chat_interno.os_id       is 'conversa da OS: o técnico dela (moviTec) e a central (MoviTalk)';
comment on column public.atend_chat_interno.chave_envio is 'identifica um envio do aparelho: repetir não duplica';
comment on column public.atend_chat_interno.escrita_em  is 'escrita sem sinal: a hora em que o técnico escreveu (created_at é a chegada)';
comment on column public.atend_chat_interno.anexo       is '{path, k: imagem|audio|video|arquivo, mime, bytes, nome, w, h, seg, apagado_em}';
comment on column public.atend_chat_interno.reacoes     is '{user_id: emoji}: uma reação por pessoa';
comment on column public.atend_chat_interno.ref         is 'lembrete: {chave, id} da mensagem lembrada';

alter table public.atend_chat_agendado
  add column if not exists tipo text not null default 'texto',
  add column if not exists ref  jsonb;
alter table public.atend_chat_leitura
  add column if not exists fixada_em timestamptz;          -- conversa fixada no alto da lista (por pessoa)

alter table public.atend_chat_interno
  drop constraint if exists atend_chat_interno_destino,
  add  constraint atend_chat_interno_destino
  check (canal is not null or dm_para is not null or grupo_id is not null or os_id is not null);

create index if not exists atend_chat_os_idx     on public.atend_chat_interno (os_id, id desc) where os_id is not null;
create index if not exists atend_chat_anexo_idx  on public.atend_chat_interno ((anexo->>'path')) where anexo is not null;
create index if not exists atend_chat_fixada_idx on public.atend_chat_interno (fixada_em) where fixada_em is not null;
create unique index if not exists atend_chat_envio_uk on public.atend_chat_interno (autor_id, chave_envio) where chave_envio is not null;

-- 2) QUEM VÊ A CONVERSA DA OS -------------------------------------------------
-- a central já enxerga pela regra de sempre (atend_chat_sel: sem dm_para). O
-- técnico só enxerga a conversa das OS que estão com ele agora.
create or replace function public.campo_chat_os_minha(p_os bigint)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from campo_os o join campo_tecnicos t on t.id = o.tecnico_id
    where o.id = p_os and t.user_id = auth.uid() and coalesce(t.status, 'ativo') <> 'inativo')
$$;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atend_chat_interno' and policyname = 'campo_chat_tec_sel') then
    create policy campo_chat_tec_sel on public.atend_chat_interno for select to authenticated
      using (os_id is not null and public.campo_chat_os_minha(os_id));
  end if;
end $$;

-- mandar direto pela API (sem o servidor): o arquivo tem de ser de quem envia
alter policy atend_chat_ins on public.atend_chat_interno
  with check (atend_liberado() and autor_id = auth.uid() and (grupo_id is null or atend_chat_membro(grupo_id))
    and (anexo is null or split_part(anexo->>'path', '/', 1) = auth.uid()::text));

-- o "visto" das conversas de OS (a central vê até onde o técnico leu)
alter policy atend_chat_leitura_sel on public.atend_chat_leitura
  using (atend_liberado() and (user_id = auth.uid() or chave = 'dm:' || auth.uid()::text or chave like 'os:%'));

-- 3) ARQUIVOS -----------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-interno', 'chat-interno', false, 10485760, array[
  'image/jpeg','image/png','image/webp','image/gif',
  'audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/aac','audio/x-m4a','audio/wav',
  'video/mp4','video/webm','video/quicktime',
  'application/pdf','text/plain','text/csv','application/zip',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- nenhuma mensagem usa este arquivo? (olha todas, inclusive as que a pessoa não vê)
create or replace function public.chat_anexo_solto(p_path text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select not exists (select 1 from atend_chat_interno m where m.anexo->>'path' = p_path)
$$;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'chat_anexo_enviar') then
    create policy chat_anexo_enviar on storage.objects for insert to authenticated
      with check (bucket_id = 'chat-interno'
        and name ~ '^[0-9a-f-]{36}/[0-9]{4}-[0-9]{2}/[0-9a-f-]{36}[.][a-z0-9]{2,5}$'
        and split_part(name, '/', 1) = (select auth.uid())::text
        and (public.atend_liberado() or public.ponto_tecnico_id() is not null));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'chat_anexo_ver') then
    create policy chat_anexo_ver on storage.objects for select to authenticated
      using (bucket_id = 'chat-interno' and (
        split_part(name, '/', 1) = (select auth.uid())::text
        or exists (select 1 from public.atend_chat_interno m where m.anexo->>'path' = objects.name)));   -- a RLS da mensagem decide
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'chat_anexo_tirar') then
    create policy chat_anexo_tirar on storage.objects for delete to authenticated
      using (bucket_id = 'chat-interno' and split_part(name, '/', 1) = (select auth.uid())::text and public.chat_anexo_solto(name));
  end if;
end $$;

-- confere o arquivo (é de quem envia e está mesmo no bucket) e devolve só os campos conhecidos
create or replace function public.chat_anexo_limpar(p_uid uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_path text := p->>'path'; v_mime text; v_bytes bigint;
begin
  if p is null or p_uid is null or jsonb_typeof(p) <> 'object' then return null; end if;
  if v_path is null or v_path !~ ('^' || p_uid::text || '/[0-9]{4}-[0-9]{2}/[0-9a-f-]{36}[.][a-z0-9]{2,5}$') then return null; end if;
  select coalesce(o.metadata->>'mimetype', ''), coalesce((o.metadata->>'size')::bigint, 0) into v_mime, v_bytes
    from storage.objects o where o.bucket_id = 'chat-interno' and o.name = v_path;
  if not found then return null; end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'path', v_path,
    'k', case when v_mime like 'image/%' then 'imagem' when v_mime like 'audio/%' then 'audio' when v_mime like 'video/%' then 'video' else 'arquivo' end,
    'mime', v_mime, 'bytes', v_bytes,
    'nome', nullif(btrim(left(regexp_replace(coalesce(p->>'nome', ''), '[[:cntrl:]<>]', '', 'g'), 120)), ''),
    'w',   case when (p->>'w')   ~ '^[0-9]{1,5}$' then (p->>'w')::int end,
    'h',   case when (p->>'h')   ~ '^[0-9]{1,5}$' then (p->>'h')::int end,
    'seg', case when (p->>'seg') ~ '^[0-9]{1,5}$' then (p->>'seg')::int end));
end $$;

-- o que mostrar na lista quando a última mensagem tem arquivo ou foi apagada
create or replace function public.chat_previa(p_texto text, p_anexo jsonb, p_apagada timestamptz)
returns text language sql immutable set search_path to 'public' as $$
  select case
    when p_apagada is not null then '🚫 Mensagem apagada'
    when p_anexo is null then p_texto
    else case p_anexo->>'k' when 'imagem' then '📷 ' when 'audio' then '🎤 ' when 'video' then '🎬 ' else '📎 ' end
      || coalesce(nullif(btrim(p_texto), ''),
           case p_anexo->>'k' when 'imagem' then 'Foto'
             when 'audio' then 'Áudio' || coalesce(' (' || ((p_anexo->>'seg')::int / 60) || ':' || lpad(((p_anexo->>'seg')::int % 60)::text, 2, '0') || ')', '')
             when 'video' then 'Vídeo' else coalesce(p_anexo->>'nome', 'Arquivo') end)
  end
$$;

-- arquivos para apagar: com mais de p_dias, ou que nenhuma mensagem usa há mais de 1 dia (o servidor apaga e avisa abaixo)
create or replace function public.chat_anexos_velhos(p_dias integer default 90)
returns setof text language sql stable security definer set search_path to 'public' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'chat-interno'
    and (o.created_at < now() - make_interval(days => greatest(p_dias, 30))
      or (o.created_at < now() - interval '1 day' and not exists (select 1 from atend_chat_interno m where m.anexo->>'path' = o.name)))
  order by o.created_at limit 200
$$;
create or replace function public.chat_anexos_apagados(p_paths text[])
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  update atend_chat_interno set anexo = anexo || jsonb_build_object('apagado_em', now())
   where anexo is not null and anexo->>'path' = any(p_paths) and anexo->>'apagado_em' is null;
  get diagnostics n = row_count; return n;
end $$;

-- 4) MOVITEC: a conversa da OS, do lado do técnico ----------------------------
create or replace function public.campo_chat_enviar(p_os_id bigint, p_chave uuid, p_texto text default null,
  p_escrita timestamptz default null, p_anexo jsonb default null, p_responde_a bigint default null, p_zumbido boolean default false)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_uid uuid := auth.uid(); v_id bigint; v_txt text := btrim(coalesce(p_texto, '')); v_anexo jsonb; v_escrita timestamptz; v_resp bigint;
begin
  -- fim = true: não adianta tentar de novo (o aparelho para e mostra o motivo)
  if v_uid is null then return json_build_object('ok', false, 'erro', 'Entre de novo no moviTec.', 'fim', false); end if;
  if p_chave is null then return json_build_object('ok', false, 'erro', 'Envio sem identificação.', 'fim', true); end if;
  select id into v_id from atend_chat_interno where autor_id = v_uid and chave_envio = p_chave;
  if found then return json_build_object('ok', true, 'id', v_id, 'repetida', true); end if;
  if not campo_chat_os_minha(p_os_id) then return json_build_object('ok', false, 'erro', 'A OS não está mais com você.', 'fim', true); end if;
  if p_zumbido then
    if exists (select 1 from atend_chat_interno where autor_id = v_uid and os_id = p_os_id and tipo = 'zumbido' and created_at > now() - interval '30 seconds') then
      return json_build_object('ok', false, 'erro', 'Espere meio minuto para chamar de novo.', 'fim', true); end if;
    v_txt := 'chamou sua atenção';
  else
    if p_anexo is not null then
      v_anexo := chat_anexo_limpar(v_uid, p_anexo);
      if v_anexo is null then return json_build_object('ok', false, 'erro', 'A foto não chegou inteira. Envie de novo.', 'fim', true); end if;
    end if;
    if v_txt = '' and v_anexo is null then return json_build_object('ok', false, 'erro', 'Escreva a mensagem.', 'fim', true); end if;
    if length(v_txt) > 2000 then return json_build_object('ok', false, 'erro', 'Mensagem longa demais (até 2.000 letras).', 'fim', true); end if;
    if (select count(*) from atend_chat_interno where autor_id = v_uid and created_at > now() - interval '1 minute') >= 40 then
      return json_build_object('ok', false, 'erro', 'Muitas mensagens seguidas. Espere um minuto.', 'fim', false); end if;
    if p_escrita between now() - interval '7 days' and now() - interval '2 minutes' then v_escrita := p_escrita; end if;
    select id into v_resp from atend_chat_interno where id = p_responde_a and os_id = p_os_id;
  end if;
  insert into atend_chat_interno (os_id, autor_id, texto, tipo, chave_envio, escrita_em, anexo, responde_a)
  values (p_os_id, v_uid, v_txt, case when p_zumbido then 'zumbido' else 'texto' end, p_chave, v_escrita, v_anexo, v_resp)
  on conflict (autor_id, chave_envio) where chave_envio is not null do nothing
  returning id into v_id;
  if v_id is null then select id into v_id from atend_chat_interno where autor_id = v_uid and chave_envio = p_chave; end if;
  return json_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.campo_chat_listar(p_os_id bigint, p_antes bigint default null)
returns table (id bigint, meu boolean, autor text, texto text, tipo text, em timestamptz, escrita_em timestamptz, anexo jsonb,
               responde_a bigint, editada boolean, apagada boolean, reacoes text[], chave_envio uuid)
language sql stable security definer set search_path to 'public' as $$
  select m.id, m.autor_id = auth.uid(), coalesce(split_part(btrim(p.nome), ' ', 1), 'Central'),
    case when m.apagada_em is null then m.texto else '' end, m.tipo, m.created_at, m.escrita_em,
    case when m.apagada_em is null then m.anexo end, m.responde_a, m.editada_em is not null, m.apagada_em is not null,
    (select array_agg(e.value) from jsonb_each_text(m.reacoes) e), case when m.autor_id = auth.uid() then m.chave_envio end
  from atend_chat_interno m left join perfis p on p.id = m.autor_id
  where m.os_id = p_os_id and campo_chat_os_minha(p_os_id) and (p_antes is null or m.id < p_antes)
  order by m.id desc limit 60
$$;

-- as conversas das minhas OS: última mensagem, quantas não li e até onde a central leu
create or replace function public.campo_chat_resumo()
returns table (os_id bigint, ultimo_id bigint, ultimo_texto text, ultimo_meu boolean, ultimo_autor text, ultimo_em timestamptz, nao_lidas integer, central_leu_ate bigint)
language plpgsql stable security definer set search_path to 'public' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or ponto_tecnico_id() is null then return; end if;
  return query
  with minhas as (
    select o.id from campo_os o join campo_tecnicos t on t.id = o.tecnico_id where t.user_id = v_uid
  ), ms as (
    select m.* from atend_chat_interno m where m.os_id in (select x.id from minhas x) and m.created_at > now() - interval '30 days' and m.tipo <> 'sistema'
  ), ult as (
    select distinct on (m.os_id) m.os_id, m.id, chat_previa(m.texto, m.anexo, m.apagada_em) as texto, m.tipo, m.autor_id, m.created_at from ms m order by m.os_id, m.id desc
  ), lido as (
    select u.os_id, coalesce(l.lido_ate, 0) as ate from ult u left join atend_chat_leitura l on l.user_id = v_uid and l.chave = 'os:' || u.os_id
  )
  select u.os_id, u.id, case when u.tipo = 'zumbido' then '🔔 chamou a atenção' else left(u.texto, 160) end, u.autor_id = v_uid,
    coalesce(split_part(btrim(p.nome), ' ', 1), 'Central'), u.created_at,
    (select count(*)::integer from ms m where m.os_id = u.os_id and m.id > d.ate and m.autor_id is distinct from v_uid and m.apagada_em is null),
    (select max(l.lido_ate) from atend_chat_leitura l where l.chave = 'os:' || u.os_id and l.user_id <> v_uid)
  from ult u join lido d on d.os_id = u.os_id left join perfis p on p.id = u.autor_id;
end $$;

create or replace function public.campo_chat_lido(p_os_id bigint, p_ate bigint)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not campo_chat_os_minha(p_os_id) then return; end if;
  insert into atend_chat_leitura as l (user_id, chave, lido_ate, lido_em) values (auth.uid(), 'os:' || p_os_id, greatest(coalesce(p_ate, 0), 0), now())
  on conflict on constraint atend_chat_leitura_pkey do update set lido_ate = greatest(l.lido_ate, excluded.lido_ate), lido_em = now();
  -- já leu no app: a notificação que esperava não precisa mais sair
  update campo_notif n set enviado_em = now(), resultado = 'já leu no app'
   where n.tipo = 'mensagem' and n.enviado_em is null and n.os_id = p_os_id
     and n.tecnico_id in (select t.id from campo_tecnicos t where t.user_id = auth.uid())
     and not exists (select 1 from atend_chat_interno m where m.os_id = p_os_id and m.id > coalesce(p_ate, 0) and m.autor_id is distinct from auth.uid());
end $$;

-- quantas pessoas da central estão com o MoviTalk aberto agora (o técnico sabe se alguém vai ver logo)
create or replace function public.campo_chat_central()
returns integer language sql stable security definer set search_path to 'public' as $$
  select case when ponto_tecnico_id() is null then 0 else (
    select count(*)::integer from atend_chat_presenca p join perfis f on f.id = p.user_id
     where p.estado <> 'offline' and p.visto_em > now() - interval '75 seconds' and (f.atendimento or f.perfil = 'admin')) end
$$;
revoke all on function public.campo_chat_central() from public, anon;
grant execute on function public.campo_chat_central() to authenticated, service_role;

-- a central escreveu: o técnico com o moviTec fechado recebe uma notificação (sai em até 1 minuto,
-- pelo pulso campo_notif; se ele ler antes no app, não sai)
alter table public.campo_notif
  drop constraint if exists campo_notif_tipo_check,
  add  constraint campo_notif_tipo_check
  check (tipo = any (array['nova','saiu','cancelada','reagendada','adiada','urgente','lembrete','teste','mensagem']));

create or replace function public.campo_chat_notif()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_tec bigint; v_user uuid;
begin
  if not exists (select 1 from campo_notif_config where id = 1 and ativo) then return null; end if;
  select t.id, t.user_id into v_tec, v_user from campo_os o join campo_tecnicos t on t.id = o.tecnico_id
   where o.id = new.os_id and coalesce(t.status, 'ativo') <> 'inativo';
  if v_tec is null or v_user is not distinct from new.autor_id then return null; end if;            -- foi o próprio técnico
  if not exists (select 1 from campo_push_tec p where p.tecnico_id = v_tec) then return null; end if;  -- nenhum aparelho inscrito
  if exists (select 1 from campo_notif n where n.tecnico_id = v_tec and n.os_id = new.os_id and n.tipo = 'mensagem' and n.enviado_em is null) then return null; end if;
  insert into campo_notif (tecnico_id, os_id, tipo) values (v_tec, new.os_id, 'mensagem');
  return null;
exception when others then
  return null;                                            -- o aviso nunca atrapalha a mensagem
end $$;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'campo_chat_notif' and tgrelid = 'public.atend_chat_interno'::regclass) then
    create trigger campo_chat_notif after insert on public.atend_chat_interno
      for each row when (new.os_id is not null and new.tipo <> 'sistema') execute function public.campo_chat_notif();
  end if;
end $$;

-- 5) MOVITALK: resumo das conversas (com as de OS, os arquivos e as fixadas) --
-- a antiga atend_chat_resumo() continua para as abas abertas antes desta versão
create or replace function public.atend_chat_resumo_v2()
returns table (chave text, ultimo_id bigint, ultimo_texto text, ultimo_tipo text, ultimo_autor uuid, ultimo_em timestamptz,
               nao_lidas integer, nao_lidas_sistema integer, lido_ate bigint, lido_pelo_outro bigint, fixada boolean)
language plpgsql security definer set search_path to 'public' as $$
declare v_eu uuid := auth.uid();
begin
  if v_eu is null or not atend_liberado() then return; end if;
  insert into atend_chat_leitura (user_id, chave, lido_ate)
  select v_eu, '*', coalesce(max(id), 0) from atend_chat_interno
  on conflict on constraint atend_chat_leitura_pkey do nothing;

  return query
  with base as (
    select coalesce((select l.lido_ate from atend_chat_leitura l where l.user_id = v_eu and l.chave = '*'), 0) as ate
  ), meus_grupos as (
    select m.grupo_id from atend_chat_grupo_membros m where m.user_id = v_eu
  ), msgs as (
    select m.id, chat_previa(m.texto, m.anexo, m.apagada_em) as texto, m.tipo, m.autor_id, m.created_at,
      case
        when m.os_id    is not null then 'os:' || m.os_id
        when m.grupo_id is not null then 'grupo:' || m.grupo_id
        when m.canal    is not null then 'canal:' || m.canal
        when m.autor_id = v_eu      then 'dm:' || m.dm_para
        else 'dm:' || m.autor_id
      end as ch
    from atend_chat_interno m
    where (m.os_id is not null and m.created_at > now() - interval '30 days')
       or (m.os_id is null and m.grupo_id is not null and m.grupo_id in (select g.grupo_id from meus_grupos g))
       or (m.os_id is null and m.grupo_id is null and m.canal is not null)
       or (m.os_id is null and m.grupo_id is null and m.canal is null and (m.dm_para = v_eu or m.autor_id = v_eu))
  ), ultima as (
    select distinct on (x.ch) x.ch, x.id, x.texto, x.tipo, x.autor_id, x.created_at from msgs x where x.ch is not null order by x.ch, x.id desc
  ), chaves as (
    select u.ch from ultima u union select 'grupo:' || g.grupo_id from meus_grupos g
  ), central as (
    -- conversa de OS é da central toda: o que alguém da central já respondeu não fica como "não lida" para os outros
    select x.ch, max(x.id) as ate from msgs x
     where x.ch like 'os:%' and x.autor_id is not null and not exists (select 1 from campo_tecnicos t where t.user_id = x.autor_id)
     group by x.ch
  ), lido as (
    select c.ch, greatest(coalesce(l.lido_ate, (select b.ate from base b)), coalesce(ct.ate, 0)) as ate, l.fixada_em is not null as fixada
    from chaves c
    left join atend_chat_leitura l on l.user_id = v_eu and l.chave = c.ch
    left join central ct on ct.ch = c.ch
  ), conta as (
    select x.ch,
      count(*) filter (where x.autor_id is not null and x.tipo not in ('fila','fila_super','sistema'))::integer as humanas,
      count(*) filter (where x.autor_id is null or x.tipo in ('fila','fila_super','sistema'))::integer as sistema
    from msgs x join lido d on d.ch = x.ch
    where x.id > d.ate and (x.autor_id is distinct from v_eu or x.tipo = 'lembrete')
    group by x.ch
  )
  select d.ch, u.id, u.texto, u.tipo, u.autor_id, u.created_at, coalesce(k.humanas, 0), coalesce(k.sistema, 0), d.ate,
    case
      when d.ch like 'dm:%' then (select lo.lido_ate from atend_chat_leitura lo where lo.user_id::text = substr(d.ch, 4) and lo.chave = 'dm:' || v_eu::text)
      when d.ch like 'os:%' then (select max(lo.lido_ate) from atend_chat_leitura lo join campo_tecnicos t on t.user_id = lo.user_id where lo.chave = d.ch)
    end,
    d.fixada
  from lido d left join ultima u on u.ch = d.ch left join conta k on k.ch = d.ch;
end $$;

create or replace function public.atend_chat_marcar_lido(p_chave text, p_ate bigint)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not atend_liberado() then return; end if;
  if p_chave is null or p_chave !~ '^(canal:.{1,60}|dm:[0-9a-f-]{36}|grupo:[0-9]+|os:[0-9]+)$' then return; end if;
  insert into atend_chat_leitura as l (user_id, chave, lido_ate, lido_em)
  values (auth.uid(), p_chave, greatest(coalesce(p_ate, 0), 0), now())
  on conflict on constraint atend_chat_leitura_pkey
  do update set lido_ate = greatest(l.lido_ate, excluded.lido_ate), lido_em = now();
end $$;

-- os dados da OS para a lista e o painel (quem atende pode não ter acesso às OS no MoviOne).
-- sem p_ids: as abertas com técnico que usa o moviTec e as que tiveram conversa nos últimos 30 dias
create or replace function public.atend_chat_os(p_ids bigint[] default null)
returns table (os_id bigint, numero integer, cliente text, cliente_id text, telefone text, endereco text, descricao text, status text, data date,
               assunto text, tecnico text, tecnico_user uuid, aberta boolean, finalizada_em timestamptz)
language sql stable security definer set search_path to 'public' as $$
  select o.id, o.numero, o.cliente, o.cliente_id, o.telefone, o.endereco, left(o.descricao, 400), o.status, o.data,
    (select btrim(regexp_replace(coalesce(a.assunto, ''), '\s+', ' ', 'g')) from ixc_assuntos a where a.id::text = o.ixc_assunto_id),
    coalesce(t.nome, o.tecnico_nome), t.user_id, o.status in ('aberta','assumida','executando','andamento'), o.finalizado_em
  from campo_os o left join campo_tecnicos t on t.id = o.tecnico_id
  where atend_liberado() and case when p_ids is not null then o.id = any(p_ids)
    else (o.status in ('aberta','assumida','executando','andamento') and t.user_id is not null and coalesce(t.status, 'ativo') <> 'inativo')
      or exists (select 1 from atend_chat_interno m where m.os_id = o.id and m.created_at > now() - interval '30 days') end
  order by o.id desc limit 200
$$;

-- 6) REAGIR, FIXAR, EDITAR, APAGAR, ENCAMINHAR --------------------------------
create or replace function public.atend_chat_vejo(p_id bigint)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select atend_liberado() and exists (select 1 from atend_chat_interno m where m.id = p_id and
    case when m.grupo_id is not null then atend_chat_membro(m.grupo_id)
         else m.dm_para is null or m.dm_para = auth.uid() or m.autor_id = auth.uid() end)
$$;

-- uma reação por pessoa; a mesma de novo tira
create or replace function public.atend_chat_reagir(p_id bigint, p_emoji text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_uid text := auth.uid()::text; v jsonb;
begin
  if not atend_chat_vejo(p_id) then return json_build_object('ok', false, 'erro', 'Mensagem não encontrada.'); end if;
  if p_emoji is null or length(p_emoji) > 12 or p_emoji ~ '[[:alnum:][:space:]<>&"''/\\]' then return json_build_object('ok', false, 'erro', 'Reação inválida.'); end if;
  update atend_chat_interno m
     set reacoes = case when m.reacoes->>v_uid = p_emoji then nullif(m.reacoes - v_uid, '{}'::jsonb)
                        else coalesce(m.reacoes, '{}'::jsonb) || jsonb_build_object(v_uid, p_emoji) end
   where m.id = p_id and m.apagada_em is null returning m.reacoes into v;
  if not found then return json_build_object('ok', false, 'erro', 'Mensagem apagada.'); end if;
  return json_build_object('ok', true, 'reacoes', v);
end $$;

-- fixa no alto da conversa (até 3); qualquer pessoa da conversa fixa e tira
create or replace function public.atend_chat_fixar(p_id bigint, p_fixar boolean)
returns json language plpgsql security definer set search_path to 'public' as $$
declare m atend_chat_interno; n integer;
begin
  if not atend_chat_vejo(p_id) then return json_build_object('ok', false, 'erro', 'Mensagem não encontrada.'); end if;
  select * into m from atend_chat_interno where id = p_id;
  if m.apagada_em is not null then return json_build_object('ok', false, 'erro', 'Mensagem apagada.'); end if;
  if p_fixar and m.fixada_em is null then
    select count(*) into n from atend_chat_interno x where x.fixada_em is not null
      and x.os_id is not distinct from m.os_id and x.grupo_id is not distinct from m.grupo_id and x.canal is not distinct from m.canal
      and (m.dm_para is null and x.dm_para is null or (least(x.autor_id, x.dm_para), greatest(x.autor_id, x.dm_para)) = (least(m.autor_id, m.dm_para), greatest(m.autor_id, m.dm_para)));
    if n >= 3 then return json_build_object('ok', false, 'erro', 'Já são 3 fixadas nesta conversa. Tire uma antes.'); end if;
  end if;
  update atend_chat_interno set fixada_em = case when p_fixar then coalesce(fixada_em, now()) end, fixada_por = case when p_fixar then coalesce(fixada_por, auth.uid()) end where id = p_id;
  return json_build_object('ok', true);
end $$;

-- fixa a conversa no alto da MINHA lista
create or replace function public.atend_chat_fixar_conversa(p_chave text, p_fixar boolean)
returns json language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not atend_liberado() then return json_build_object('ok', false, 'erro', 'Sem acesso.'); end if;
  if p_chave is null or p_chave !~ '^(canal:.{1,60}|dm:[0-9a-f-]{36}|grupo:[0-9]+|os:[0-9]+)$' then return json_build_object('ok', false, 'erro', 'Conversa inválida.'); end if;
  if p_fixar and (select count(*) from atend_chat_leitura where user_id = auth.uid() and fixada_em is not null and chave <> p_chave) >= 5 then
    return json_build_object('ok', false, 'erro', 'Já são 5 conversas fixadas. Tire uma antes.'); end if;
  insert into atend_chat_leitura as l (user_id, chave, lido_ate, lido_em, fixada_em)
  values (auth.uid(), p_chave, coalesce((select b.lido_ate from atend_chat_leitura b where b.user_id = auth.uid() and b.chave = '*'), 0), now(), case when p_fixar then now() end)
  on conflict on constraint atend_chat_leitura_pkey do update set fixada_em = case when p_fixar then coalesce(l.fixada_em, now()) end;
  return json_build_object('ok', true);
end $$;

-- edita a própria mensagem até 24 h depois
create or replace function public.atend_chat_editar(p_id bigint, p_texto text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_txt text := btrim(coalesce(p_texto, '')); m atend_chat_interno;
begin
  if auth.uid() is null or not atend_liberado() then return json_build_object('ok', false, 'erro', 'Sem acesso.'); end if;
  select * into m from atend_chat_interno where id = p_id and autor_id = auth.uid() and tipo = 'texto' and apagada_em is null;
  if not found then return json_build_object('ok', false, 'erro', 'Só dá para editar a própria mensagem.'); end if;
  if m.created_at < now() - interval '24 hours' then return json_build_object('ok', false, 'erro', 'Passou de 24 horas: não dá mais para editar.'); end if;
  if v_txt = '' and m.anexo is null then return json_build_object('ok', false, 'erro', 'Escreva a mensagem.'); end if;
  if length(v_txt) > 4000 then return json_build_object('ok', false, 'erro', 'Mensagem longa demais (até 4.000 letras).'); end if;
  if v_txt is distinct from m.texto then update atend_chat_interno set texto = v_txt, editada_em = now() where id = p_id; end if;
  return json_build_object('ok', true);
end $$;

-- apaga para todos: a própria até 24 h depois; administrador, qualquer uma. Devolve o arquivo que ficou sem uso
create or replace function public.atend_chat_apagar(p_id bigint)
returns json language plpgsql security definer set search_path to 'public' as $$
declare m atend_chat_interno; v_path text;
begin
  if not atend_chat_vejo(p_id) then return json_build_object('ok', false, 'erro', 'Mensagem não encontrada.'); end if;
  select * into m from atend_chat_interno where id = p_id;
  if m.autor_id is null or m.tipo not in ('texto', 'lembrete') then return json_build_object('ok', false, 'erro', 'Este aviso não pode ser apagado.'); end if;
  if m.apagada_em is not null then return json_build_object('ok', true); end if;
  if not is_admin() then
    if m.autor_id <> auth.uid() then return json_build_object('ok', false, 'erro', 'Só dá para apagar a própria mensagem.'); end if;
    if m.created_at < now() - interval '24 hours' then return json_build_object('ok', false, 'erro', 'Passou de 24 horas: só um administrador apaga.'); end if;
  end if;
  v_path := m.anexo->>'path';
  update atend_chat_interno set texto = '', anexo = null, reacoes = null, fixada_em = null, fixada_por = null, ref = null, apagada_em = now() where id = p_id;
  return json_build_object('ok', true, 'arquivo', case when v_path is not null and chat_anexo_solto(v_path) then v_path end);
end $$;

create or replace function public.atend_chat_destino_ok(p_chave text)
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not atend_liberado() then return false; end if;
  if p_chave = 'canal:Geral' then return true; end if;
  if p_chave ~ '^dm:[0-9a-f-]{36}$' then return exists (select 1 from perfis where id::text = substr(p_chave, 4) and (atendimento or id = auth.uid())); end if;
  if p_chave ~ '^grupo:[0-9]{1,18}$' then return atend_chat_membro(substr(p_chave, 7)::bigint); end if;
  if p_chave ~ '^os:[0-9]{1,18}$' then return exists (select 1 from campo_os where id = substr(p_chave, 4)::bigint and tecnico_id is not null); end if;
  return false;
end $$;

create or replace function public.atend_chat_encaminhar(p_id bigint, p_chaves text[])
returns json language plpgsql security definer set search_path to 'public' as $$
declare m atend_chat_interno; ch text; n integer := 0;
begin
  if not atend_chat_vejo(p_id) then return json_build_object('ok', false, 'erro', 'Mensagem não encontrada.'); end if;
  select * into m from atend_chat_interno where id = p_id and tipo = 'texto' and apagada_em is null and autor_id is not null;
  if not found then return json_build_object('ok', false, 'erro', 'Esta mensagem não pode ser encaminhada.'); end if;
  if coalesce(array_length(p_chaves, 1), 0) not between 1 and 5 then return json_build_object('ok', false, 'erro', 'Escolha de 1 a 5 conversas.'); end if;
  foreach ch in array p_chaves loop
    if not atend_chat_destino_ok(ch) then return json_build_object('ok', false, 'erro', 'Uma das conversas não aceita mensagem sua.'); end if;
  end loop;
  foreach ch in array (select array_agg(distinct x) from unnest(p_chaves) x) loop
    insert into atend_chat_interno (autor_id, texto, anexo, encaminhada, canal, dm_para, grupo_id, os_id)
    values (auth.uid(), m.texto, m.anexo, true,
      case when ch like 'canal:%' then substr(ch, 7) end, case when ch like 'dm:%' then substr(ch, 4)::uuid end,
      case when ch like 'grupo:%' then substr(ch, 7)::bigint end, case when ch like 'os:%' then substr(ch, 4)::bigint end);
    n := n + 1;
  end loop;
  return json_build_object('ok', true, 'n', n);
end $$;

-- 7) LEMBRETE NA HORA e mensagens programadas ---------------------------------
-- o lembrete é uma mensagem para mim mesmo ("Anotações e lembretes"), que toca na hora
create or replace function public.atend_chat_lembrar(p_quando timestamptz, p_texto text, p_ref bigint default null)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_uid uuid := auth.uid(); v_txt text := btrim(left(coalesce(p_texto, ''), 500)); m atend_chat_interno; v_ref jsonb; v_id bigint;
begin
  if v_uid is null or not atend_liberado() then return json_build_object('ok', false, 'erro', 'Sem acesso.'); end if;
  if p_quando is null or p_quando < now() - interval '1 minute' then return json_build_object('ok', false, 'erro', 'Escolha um horário no futuro.'); end if;
  if p_quando > now() + interval '1 year' then return json_build_object('ok', false, 'erro', 'Escolha uma data em até 1 ano.'); end if;
  if v_txt = '' then return json_build_object('ok', false, 'erro', 'Escreva do que você quer ser lembrado.'); end if;
  if (select count(*) from atend_chat_agendado where autor_id = v_uid and enviado_em is null) >= 100 then return json_build_object('ok', false, 'erro', 'Você já tem 100 programados. Cancele algum antes.'); end if;
  if p_ref is not null and atend_chat_vejo(p_ref) then
    select * into m from atend_chat_interno where id = p_ref;
    v_ref := jsonb_build_object('id', m.id, 'chave', case when m.os_id is not null then 'os:' || m.os_id when m.grupo_id is not null then 'grupo:' || m.grupo_id
      when m.canal is not null then 'canal:' || m.canal when m.autor_id = v_uid then 'dm:' || m.dm_para else 'dm:' || m.autor_id end);
  end if;
  insert into atend_chat_agendado (dm_para, autor_id, texto, quando, tipo, ref)
  values (v_uid, v_uid, v_txt, p_quando, 'lembrete', v_ref) returning id into v_id;
  return json_build_object('ok', true, 'id', v_id);
end $$;

-- entrega o que venceu: programadas, lembretes e o prazo das tarefas (uma vez cada; roda a cada minuto)
create or replace function public.atend_chat_entregar()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare a record; t record; n integer := 0;
begin
  if not exists (select 1 from atend_chat_agendado where enviado_em is null and quando <= now())
     and not exists (select 1 from atend_tarefas where status = 'pendente' and avisado_em is null and prazo <= now()) then return 0; end if;
  for a in update atend_chat_agendado set enviado_em = now()
            where id in (select id from atend_chat_agendado where enviado_em is null and quando <= now() order by quando limit 50 for update skip locked)
            returning * loop
    begin
      insert into atend_chat_interno (canal, dm_para, grupo_id, autor_id, texto, tipo, ref)
      values (a.canal, a.dm_para, a.grupo_id, a.autor_id, a.texto, case when a.tipo = 'lembrete' then 'lembrete' else 'texto' end, a.ref);
      n := n + 1;
    exception when others then
      update atend_chat_agendado set erro = left(sqlerrm, 250) where id = a.id;
    end;
  end loop;
  for t in update atend_tarefas set avisado_em = now()
            where id in (select id from atend_tarefas where status = 'pendente' and avisado_em is null and prazo <= now() order by prazo limit 50 for update skip locked)
            returning * loop
    begin
      insert into atend_chat_interno (dm_para, autor_id, texto, tipo)
      values (t.responsavel_id, coalesce(t.criado_por, t.responsavel_id), '⏰ O prazo da tarefa "' || t.titulo || '" chegou e ela ainda está pendente.',
        case when coalesce(t.criado_por, t.responsavel_id) = t.responsavel_id then 'lembrete' else 'texto' end);
      n := n + 1;
    exception when others then null; end;
  end loop;
  return n;
end $$;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'chat-agendado') then
    perform cron.schedule('chat-agendado', '* * * * *', 'select public.atend_chat_entregar();');
  end if;
end $$;

-- 8) QUEM PODE CHAMAR ----------------------------------------------------------
revoke all on function public.campo_chat_os_minha(bigint), public.campo_chat_enviar(bigint, uuid, text, timestamptz, jsonb, bigint, boolean),
  public.campo_chat_listar(bigint, bigint), public.campo_chat_resumo(), public.campo_chat_lido(bigint, bigint),
  public.atend_chat_resumo_v2(), public.atend_chat_os(bigint[]), public.atend_chat_vejo(bigint), public.atend_chat_reagir(bigint, text),
  public.atend_chat_fixar(bigint, boolean), public.atend_chat_fixar_conversa(text, boolean), public.atend_chat_editar(bigint, text),
  public.atend_chat_apagar(bigint), public.atend_chat_destino_ok(text), public.atend_chat_encaminhar(bigint, text[]),
  public.atend_chat_lembrar(timestamptz, text, bigint), public.chat_anexo_solto(text), public.chat_previa(text, jsonb, timestamptz) from public, anon;
grant execute on function public.campo_chat_os_minha(bigint), public.campo_chat_enviar(bigint, uuid, text, timestamptz, jsonb, bigint, boolean),
  public.campo_chat_listar(bigint, bigint), public.campo_chat_resumo(), public.campo_chat_lido(bigint, bigint),
  public.atend_chat_resumo_v2(), public.atend_chat_os(bigint[]), public.atend_chat_vejo(bigint), public.atend_chat_reagir(bigint, text),
  public.atend_chat_fixar(bigint, boolean), public.atend_chat_fixar_conversa(text, boolean), public.atend_chat_editar(bigint, text),
  public.atend_chat_apagar(bigint), public.atend_chat_destino_ok(text), public.atend_chat_encaminhar(bigint, text[]),
  public.atend_chat_lembrar(timestamptz, text, bigint), public.chat_anexo_solto(text), public.chat_previa(text, jsonb, timestamptz) to authenticated, service_role;
-- só o servidor e o próprio banco
revoke all on function public.chat_anexo_limpar(uuid, jsonb), public.chat_anexos_velhos(integer), public.chat_anexos_apagados(text[]),
  public.atend_chat_entregar(), public.campo_chat_notif() from public, anon, authenticated;
grant execute on function public.chat_anexo_limpar(uuid, jsonb), public.chat_anexos_velhos(integer), public.chat_anexos_apagados(text[]), public.atend_chat_entregar() to service_role;
