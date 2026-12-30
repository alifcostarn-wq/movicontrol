-- COBRANÇA: a IA analisa como cada cliente paga (aplicada como cobranca_analista)
-- ---------------------------------------------------------------------------
-- Quem paga sozinho, antes ou no dia, não precisa do lembrete antes do vencimento.
-- A IA diz, a conta do servidor confere (api/_cobranca_analista.js) e a decisão fica
-- aqui. Só vale para as mensagens com cfg.ia_lembrete ligado.
create table if not exists public.atend_cobranca_analises (
  cliente_ixc_id text primary key,
  pular          boolean  not null default false,   -- a decisão que vale: sem o lembrete antes
  ia             boolean,                            -- a IA disse que não precisa (antes da conferência)
  leitura        text     not null default '',       -- como costuma pagar, pelos números
  da_ia          boolean  not null default false,    -- sem uso
  jeito          text,
  dias           smallint[] not null default '{}',   -- quando pagou: -3 = três dias antes
  vencida        smallint not null default 0,
  dia_sugerido   smallint,                           -- paga sempre depois, sempre perto deste dia
  analisado_em   timestamptz not null default now()
);
alter table public.atend_cobranca_analises enable row level security;
revoke all on public.atend_cobranca_analises from public, anon, authenticated;
grant select, insert, update, delete on public.atend_cobranca_analises to service_role;

-- De manhã cedo, longe do horário das conversas (a IA do atendimento usa a mesma cota).
-- Só chama quando há cliente com fatura vencendo em até 9 dias e sem análise recente.
create or replace function public.cobranca_analise_pulso()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  c jsonb; v_token text; v_agora timestamp := now() at time zone 'America/Fortaleza';
begin
  if to_char(v_agora, 'HH24:MI') not between '05:10' and '08:40' then return; end if;
  select dados into c from public.atend_cobranca_config where id = 1;
  if c is null or coalesce(c->>'ia_analisa', 'true') = 'false' then return; end if;
  if exists (select 1 from public.api_travas where chave = 'cobranca_analise' and ate > now()) then return; end if;
  if not exists (
    select 1 from public.ixc_areceber a
    join public.clientes_contratos k on k.ixc_cliente_id::text = a.ixc_cliente_id::text and k.status_contrato = 'A'
    left join public.atend_cobranca_analises n on n.cliente_ixc_id = a.ixc_cliente_id::text
    where a.status in ('A', 'P') and a.removido = false and a.aberto > 0
      and a.vencimento between v_agora::date + 1 and v_agora::date + 9
      and (n.analisado_em is null or n.analisado_em < now() - interval '20 days')) then return; end if;
  select token into v_token from public.atend_whatsapp_monitor where id = 1;
  if v_token is null then return; end if;
  perform net.http_post(
    url := 'https://movicontrol.vercel.app/api/atendimento',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-monitor-token', v_token),
    body := '{"acao":"cobranca.analisar"}'::jsonb,
    timeout_milliseconds := 58000);
end;
$$;
revoke execute on function public.cobranca_analise_pulso() from public, anon, authenticated;
grant execute on function public.cobranca_analise_pulso() to service_role;

select cron.schedule('cobranca-analise', '4-59/10 8-11 * * *', 'select public.cobranca_analise_pulso();');
