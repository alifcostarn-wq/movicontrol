-- A fila é interna. Clientes continuam sendo espelhados pela chave ixc_id.
alter table public.atend_vendas
  add column id uuid not null default gen_random_uuid() unique,
  add column em_processamento timestamptz,
  add column detalhe text;
create index atend_vendas_fila on public.atend_vendas(recebido_em desc) where recebido_em is not null;
-- A reserva é por CPF, inclusive quando chegam dois convites diferentes.
create unique index atend_vendas_reserva on public.atend_vendas ((pedido->>'cpf'))
 where situacao in ('consultando IXC','incluindo no IXC','verificar inclusão no IXC','cadastrado no IXC','aguardando espelho');
create table public.atend_vendas_config (
 id smallint primary key check (id=1),
 filial_id integer not null check(filial_id>0),
 id_tipo_cliente integer not null check(id_tipo_cliente>0),
 automatico boolean not null default false,
 alterado_por uuid not null,
 alterado_em timestamptz not null default now()
);
alter table public.atend_vendas_config enable row level security;
revoke all on public.atend_vendas_config from public,anon,authenticated;
grant select,insert,update on public.atend_vendas_config to service_role;
