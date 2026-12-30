-- Aba Configuração da Cobrança (30/12/2026): histórico das regras e o que a equipe já fez em cada processo.
-- As regras ficam em atend_cobranca_config.dados (processos); as contas, em api/_cobranca_regras.js. Só aditivo.
create table if not exists public.atend_cobranca_regras_hist (
  id bigint generated always as identity primary key,
  quando timestamptz not null default now(),
  quem uuid, quem_nome text,
  mudancas jsonb not null check (jsonb_typeof(mudancas) = 'array')   -- [["Bloqueio da internet: prazo", "10 dias", "12 dias"]]
);
create index if not exists atend_cobranca_regras_hist_quando on public.atend_cobranca_regras_hist (quando desc);

-- carta enviada, contrato encerrado: o que o IXC não conta sozinho
create table if not exists public.atend_cobranca_andamentos (
  id bigint generated always as identity primary key,
  processo text not null check (processo in ('reducao', 'bloqueio', 'carta', 'rescisao', 'negativacao')),
  contrato_ixc_id text not null, cliente_ixc_id text not null, fatura_id text not null,
  feito_em timestamptz not null default now(), feito_por uuid, feito_por_nome text,
  unique (processo, contrato_ixc_id, fatura_id)
);

do $$ declare t text; begin
  foreach t in array array['atend_cobranca_regras_hist', 'atend_cobranca_andamentos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
