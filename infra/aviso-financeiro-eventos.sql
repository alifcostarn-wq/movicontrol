-- ============================================================================
-- AVISOS DO CONTAS A PAGAR NO GRUPO DO FINANCEIRO: o gatilho que enfileira
-- ----------------------------------------------------------------------------
-- Cada pagamento, cancelamento ou estorno de conta a pagar no MoviOne vira uma
-- linha em atend_financeiro_eventos; quem manda ao grupo é o MoviTalk
-- (api/atendimento.js), juntando os que chegam perto um do outro.
-- (A tabela e o gatilho atend_fin_evento_trg em lancamentos já existem.)
-- ============================================================================
create or replace function public.atend_fin_evento()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  ant lancamentos%rowtype;
begin
  -- só contas a pagar, e linha apagada não avisa nada
  if new.tipo is distinct from 'pagar' or new.origem = 'ixc' or coalesce(current_setting('ixc.receber', true), '') = 'on' then return null; end if;
  if coalesce(new.deletado, false) then return null; end if;
  if tg_op = 'UPDATE' then ant := old; end if;

  -- BAIXA: título que passou a "Pago". A baixa parcial entra aqui também,
  -- porque ela nasce como linha nova já paga, apontando para o título-pai.
  -- Menos a que nasce com o título já quitado: é o último pagamento mudando de
  -- lugar (quando se estorna outra parte), e não um pagamento novo.
  if new.status = 'Pago' and (tg_op = 'INSERT' or ant.status is distinct from 'Pago')
     and not (tg_op = 'INSERT' and new.parcial_de is not null
              and exists (select 1 from lancamentos p where p.id = new.parcial_de and p.status = 'Pago')) then
    insert into atend_financeiro_eventos
      (lancamento_id, evento, parcial, descricao, valor, vencimento, conta)
    values (new.id, 'pago', new.parcial_de is not null, new.historico,
            coalesce(nullif(new.pago, 0), ant.a_pagar, new.a_pagar), new.data, new.conta);
  end if;

  -- CANCELAMENTO: o cancelamento zera os valores, então o que foi cancelado
  -- só existe na linha ANTERIOR.
  if coalesce(new.cancelado, false) and (tg_op = 'INSERT' or not coalesce(ant.cancelado, false)) then
    insert into atend_financeiro_eventos
      (lancamento_id, evento, parcial, descricao, valor, vencimento, conta, autor_email)
    values (new.id, 'cancelado', new.parcial_de is not null, new.historico,
            coalesce(nullif(ant.a_pagar, 0), nullif(ant.pago, 0), nullif(new.a_pagar, 0), 0),
            new.data, new.conta, new.cancelado_por);
  end if;

  -- ESTORNO: o valor pago volta a ser dívida. Idem: o valor está no ANTES.
  if coalesce(new.estornado, false) and (tg_op = 'INSERT' or not coalesce(ant.estornado, false)) then
    insert into atend_financeiro_eventos
      (lancamento_id, evento, parcial, descricao, valor, vencimento, conta, autor_email)
    values (new.id, 'estornado', new.parcial_de is not null, new.historico,
            coalesce(nullif(ant.pago, 0), nullif(new.a_pagar, 0), 0),
            new.data, new.conta, new.estornado_por);
  end if;

  return null;
exception when others then
  -- um aviso que não deu para enfileirar NUNCA pode derrubar o pagamento
  return null;
end $function$;
