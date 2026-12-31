-- ============================================================================
-- COBRANÇA — de quem é o telefone (já aplicado em 31/12/2026)
-- ----------------------------------------------------------------------------
-- O nome e o valor da dívida não podem chegar a outra pessoa. Quando o mesmo telefone
-- está no cadastro de clientes ativos com CPF/CNPJ diferentes, a cobrança espera a
-- equipe confirmar de quem ele é. Quem usa: api/atendimento.js (telefonesRepetidos).
-- ============================================================================

-- o telefone que a equipe conferiu com o cliente (trocou no cadastro: confirma de novo)
alter table public.atend_cobranca_clientes add column if not exists fone_confirmado text;
comment on column public.atend_cobranca_clientes.fone_confirmado is 'telefone que a equipe confirmou ser deste cliente, quando o mesmo número está em outro cadastro';

-- clientes ativos cujo telefone de cobrança também é o de outro cliente ativo, com outro
-- documento. O telefone é o mesmo que a cobrança usa: whatsapp e, sem ele, tel1. O número
-- com e sem o 9º dígito é o mesmo (compara o DDD e os 8 últimos).
create or replace function public.cobranca_fones_repetidos()
returns table (ixc_id text, outros jsonb)
language sql stable
set search_path to 'public'
as $$
  with a as (
    select c.ixc_id,
           coalesce(nullif(trim(c.razao), ''), nullif(trim(c.nome), ''), nullif(trim(c.nome_social), ''), 'cliente') as nome,
           regexp_replace(coalesce(c.cnpj, ''), '\D', '', 'g') as doc,
           regexp_replace(regexp_replace(coalesce(nullif(c.whatsapp, ''), c.tel1, ''), '\D', '', 'g'), '^55(?=\d{10,11}$)', '') as d
      from public.clientes c
     where c.ixc_id is not null
       and exists (select 1 from public.clientes_contratos k where k.ixc_cliente_id = c.ixc_id and k.status_contrato = 'A')
  ), k as (
    select a.*, case when length(a.d) in (10, 11) then left(a.d, 2) || right(a.d, 8) end as chave from a
  )
  select x.ixc_id, jsonb_agg(jsonb_build_object('id', y.ixc_id, 'nome', y.nome) order by y.ixc_id)
    from k x join k y on y.chave = x.chave and y.ixc_id <> x.ixc_id and (x.doc = '' or y.doc = '' or x.doc <> y.doc)
   where x.chave is not null
   group by x.ixc_id;
$$;
revoke all on function public.cobranca_fones_repetidos() from public, anon, authenticated;
grant execute on function public.cobranca_fones_repetidos() to service_role;

notify pgrst, 'reload schema';
