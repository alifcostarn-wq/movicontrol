-- COBRANÇA: o banco dispara a rodada automática (aplicada como cobranca_pulso)
-- ---------------------------------------------------------------------------
-- A rodada só andava de carona no MoviTalk (painel aberto ou mensagem chegando) e no
-- agendador diário da Vercel, às 8h, antes do horário de envio. Num sábado sem ninguém
-- com o painel aberto, nada sairia. Agora o banco chama a cada 2 minutos, só:
--   * com algum aviso automático ligado e sem pausa;
--   * no dia da semana e na hora de enviar da configuração (o feriado o servidor vê);
--   * quando a trava "cobranca" venceu: sem nada na fila ela dura 10 minutos, então são
--     umas 60 chamadas por dia, e nenhuma quando o painel aberto já fez a rodada.
create or replace function public.cobranca_pulso()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  c jsonb; v_token text; v_agora timestamp := now() at time zone 'America/Fortaleza';
begin
  select dados into c from public.atend_cobranca_config where id = 1;
  if c is null or coalesce(c->>'pausar_tudo', 'false') = 'true' then return; end if;
  if 'true' not in (coalesce(c->>'auto_faturamento', 'false'), coalesce(c->>'auto_risco', 'false'), coalesce(c->>'auto_recuperacao', 'false')) then return; end if;
  if jsonb_typeof(c->'dias_semana') = 'array' and not (c->'dias_semana') @> to_jsonb(extract(dow from v_agora)::int) then return; end if;
  if to_char(v_agora, 'HH24:MI') not between coalesce(nullif(c->>'hora_inicio', ''), '00:00') and coalesce(nullif(c->>'hora_fim', ''), '23:59') then return; end if;
  if exists (select 1 from public.api_travas where chave = 'cobranca' and ate > now()) then return; end if;
  select token into v_token from public.atend_whatsapp_monitor where id = 1;
  if v_token is null then return; end if;
  perform net.http_post(
    url := 'https://movicontrol.vercel.app/api/atendimento',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-monitor-token', v_token),
    body := '{"acao":"cobranca.rodada"}'::jsonb,
    timeout_milliseconds := 58000);
end;
$$;
revoke execute on function public.cobranca_pulso() from public, anon, authenticated;
grant execute on function public.cobranca_pulso() to service_role;

select cron.schedule('cobranca-pulso', '*/2 * * * *', 'select public.cobranca_pulso();');
