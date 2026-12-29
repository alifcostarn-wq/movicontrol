-- Contas a Pagar em módulo próprio: campos novos (vazios nas contas que já existem) e permissão da tela "pagar".
alter table public.lancamentos
  add column if not exists agendado_para date,
  add column if not exists forma_pagamento text,
  add column if not exists documento text,
  add column if not exists aprovacao text;
-- conta fechada com valor diferente do que estava em aberto ("A conta é deste valor", 29/12/2026):
-- guarda quanto ela era, e o estorno devolve este valor à conta
alter table public.lancamentos add column if not exists valor_previsto numeric;
comment on column public.lancamentos.agendado_para is 'Dia marcado para pagar (Contas a Pagar › Agendamentos). Só marca o dia: não manda nada ao banco.';
comment on column public.lancamentos.forma_pagamento is 'Pix, Boleto, Transferência, Débito automático, Cartão ou Dinheiro. Vazio = não informada.';
comment on column public.lancamentos.documento is 'Número do boleto ou da nota da conta a pagar.';
comment on column public.lancamentos.aprovacao is 'pendente = espera aprovação antes de pagar. Vazio = aprovada.';

create or replace function public.telas_do_grupo(p_grupo text) returns text[] language sql immutable set search_path = public as $$
  select case p_grupo
    when 'financeiro' then array['painel','diario','fluxo','pagar','contas','compras','tesouraria','caixa','simulador',
                                 'governanca','planejamento','intel','analises','bancos','plano','fornecedores']
    when 'requisicoes' then array['compras','cp-estoque']
    else array[]::text[]
  end
$$;

create or replace function public.ponto_ve_valores() returns boolean language sql stable security definer set search_path = '' as $$
  select public.ponto_permitido('ver') and exists (
    select 1 from public.perfis p where p.id = (select auth.uid())
      and (p.perfil = 'admin' or (jsonb_typeof(p.modulos) = 'array' and p.modulos ? 'pagar')));
$$;

-- quem tinha "Contas a Pagar/Receber" fica com os dois módulos (e com o mesmo "só ver")
update public.perfis set modulos = modulos || '["pagar"]'::jsonb
 where jsonb_typeof(modulos) = 'array' and modulos ? 'contas' and not modulos ? 'pagar';
update public.perfis set modulos_ver = modulos_ver || '["pagar"]'::jsonb
 where jsonb_typeof(modulos_ver) = 'array' and modulos_ver ? 'contas' and not modulos_ver ? 'pagar';
