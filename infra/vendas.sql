create table public.atend_vendas (
 token_hash text primary key,
 conversa_id bigint not null,
 criado_em timestamptz not null default now(),
 recebido_em timestamptz,
 pedido jsonb,
 situacao text not null default 'convite',
 ixc_id bigint
);
alter table public.atend_vendas enable row level security;
revoke all on public.atend_vendas from anon,authenticated,public;
grant select,insert,update on public.atend_vendas to service_role;
create index atend_vendas_conversa on public.atend_vendas(conversa_id, recebido_em desc);
