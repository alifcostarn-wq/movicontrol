-- Análise do Contas a Receber (30/12/2026): o que as abas Projeção e Indicadores (e as seguintes)
-- leem além de ixc_receber_ler. Só aditivo; rodar em migrações pequenas.

-- Etapa 1 (migração movione_receber_analise_1): o grupo de cada cliente na Cobrança inteligente,
-- para a previsão de entradas. A tabela atend_cobranca_perfis só é lida pelo MoviTalk; aqui vale a
-- mesma regra de quem pode ver o Contas a Receber.
create or replace function public.ixc_receber_perfis()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.ixc_receber_pode_ler() then raise exception 'Seu usuário não pode ver o Contas a Receber' using errcode = '42501'; end if;
  return jsonb_build_object(
    'em', (select max(p.atualizado_em) from atend_cobranca_perfis p),
    -- cliente do IXC → [faixa (1 paga em dia … 4 risco alto), chance (%) de passar de 3, 7 e 15 dias, atraso típico]
    'perfis', coalesce((select jsonb_object_agg(p.ixc_id, jsonb_build_array(p.faixa, p.chance_3, p.chance_7, p.chance_15, p.atraso_tipico))
                          from atend_cobranca_perfis p where p.faixa between 1 and 4), '{}'::jsonb));
end $$;
revoke all on function public.ixc_receber_perfis() from public, anon;
grant execute on function public.ixc_receber_perfis() to authenticated, service_role;

-- Etapa 2 (migração movione_receber_analise_2, 30/12/2026): ixc_receber_ler passou a mandar a forma de
-- pagamento de cada recebimento (tipo_recebimento: P Pix, B boleto, D dinheiro, CD cartão) e, em cada
-- título, se a baixa foi à mão (M) ou pelo retorno do banco (R). A função continua em infra/ixc-receber.sql
-- (parte 3); a migração foi só o "create or replace" dela, sem mudar quem pode chamar.
