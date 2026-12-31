-- ============================================================================
-- COBRANÇA — o boleto e o Pix de cada envio (já aplicado em 31/12/2026)
-- ----------------------------------------------------------------------------
-- Em 12/12 o IXC demorou mais de 20 s para gerar os boletos: 14 clientes receberam
-- o texto sem boleto e sem Pix, e nada os mandava depois. Quem usa:
-- api/atendimento.js (entregarCobranca, completarAnexos, tratarAckMensagem).
-- ============================================================================

-- 1. qual mensagem levou o boleto e qual levou o código Pix (para mostrar entregue/lido
--    e para saber que o anexo daquela fatura já saiu)
-- 2. quantas vezes o anexo que faltou foi pedido de novo no mesmo dia, e quando
alter table public.atend_cobranca_envios
  add column if not exists wa_boleto text,
  add column if not exists wa_pix text,
  add column if not exists anexo_tentativas smallint not null default 0,
  add column if not exists anexo_tentado_em timestamptz;

comment on column public.atend_cobranca_envios.wa_boleto is 'id no WhatsApp da mensagem que levou o boleto em PDF';
comment on column public.atend_cobranca_envios.wa_pix is 'id no WhatsApp da mensagem que levou o código Pix';
comment on column public.atend_cobranca_envios.anexo_tentativas is 'quantas vezes o anexo que faltou foi buscado de novo (só no dia do envio)';

-- A confirmação do WhatsApp (entregue, lido) às vezes chega antes de a mensagem estar
-- gravada aqui. atend_aplicar_status responde "não mudou" nos dois casos; esta separa:
--   1 = mudou, 0 = a mensagem existe e não mudou, -1 = a mensagem ainda não está aqui
create or replace function public.atend_status_da_mensagem(p_wa_id text, p_novo text)
returns integer
language sql
set search_path to 'public'
as $$
  with alvo as (
    update public.atend_mensagens m
       set status = p_novo,
           status_em = now(),
           erro = case when m.status = 'erro' then null else m.erro end
     where m.wa_id = p_wa_id
       and m.direcao <> 'in'
       and (
         (m.status = 'erro' and p_novo in ('enviado', 'entregue', 'lido'))
         or (case p_novo when 'enviado' then 1 when 'entregue' then 2 when 'lido' then 3 when 'erro' then 9 else 0 end)
          > (case coalesce(m.status, 'pendente') when 'pendente' then 0 when 'enviando' then 0 when 'enviado' then 1
                when 'entregue' then 2 when 'lido' then 3 when 'erro' then 9 else -1 end)
       )
    returning 1
  )
  select case when exists (select 1 from alvo) then 1
              when exists (select 1 from public.atend_mensagens m where m.wa_id = p_wa_id) then 0
              else -1 end;
$$;
revoke all on function public.atend_status_da_mensagem(text, text) from public, anon, authenticated;
grant execute on function public.atend_status_da_mensagem(text, text) to service_role;

notify pgrst, 'reload schema';
