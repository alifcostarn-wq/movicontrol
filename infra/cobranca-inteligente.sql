-- Cobrança inteligente (30/12/2026): score no servidor, modos por score, textos da IA
-- e o tratamento de cada cliente. Só aditivo. As contas ficam em api/_score.js e
-- api/_cobranca.js; estas tabelas só são lidas e gravadas pelo servidor.

-- o retrato de cada cliente, refeito todo dia pelo servidor
alter table public.atend_cobranca_perfis
  add column if not exists faixa smallint, add column if not exists chance_3 smallint, add column if not exists chance_7 smallint,
  add column if not exists chance_15 smallint, add column if not exists atraso_tipico smallint, add column if not exists fatores jsonb,
  add column if not exists valor_medio numeric(12,2), add column if not exists vencido numeric(12,2), add column if not exists meses smallint;
comment on column public.atend_cobranca_perfis.faixa is '1 paga em dia (85+), 2 às vezes esquece (70-84), 3 costuma atrasar (50-69), 4 risco alto (<50)';
comment on column public.atend_cobranca_perfis.chance_3 is 'Chance (%) de a próxima fatura passar de 3 dias de atraso, pela curva conferida com o histórico';

-- a curva score → chance e a conferência com o passado
alter table public.atend_cobranca_config add column if not exists previsao jsonb, add column if not exists previsao_em timestamptz;

-- de que modo e com que texto cada mensagem saiu
alter table public.atend_cobranca_envios add column if not exists faixa smallint, add column if not exists texto_id bigint;

-- os quatro modos: em que dias avisar, com o que junto, e os limites de cada um
create table if not exists public.atend_cobranca_modos (
  faixa smallint primary key check (faixa between 1 and 4),
  passos jsonb not null check (jsonb_typeof(passos) = 'array'),      -- [{"dias": -3, "boleto": true, "pix": true}]
  intervalo_dias smallint not null check (intervalo_dias between 0 and 15),
  max_mes smallint not null check (max_mes between 1 and 20),
  tom text,
  updated_at timestamptz not null default now(), updated_by uuid
);
insert into public.atend_cobranca_modos (faixa, passos, intervalo_dias, max_mes, tom) values
 (1, '[{"dias":-3,"boleto":true,"pix":true},{"dias":0,"boleto":false,"pix":true},{"dias":3,"boleto":false,"pix":true},{"dias":7,"boleto":true,"pix":true},{"dias":15,"boleto":true,"pix":true},{"dias":30,"boleto":true,"pix":true}]', 3, 5,
  'Leve e agradecido. É quem paga certo: se atrasou, foi esquecimento.'),
 (2, '[{"dias":-3,"boleto":true,"pix":true},{"dias":0,"boleto":false,"pix":true},{"dias":2,"boleto":false,"pix":true},{"dias":5,"boleto":false,"pix":true},{"dias":8,"boleto":true,"pix":true},{"dias":15,"boleto":true,"pix":true},{"dias":30,"boleto":true,"pix":true}]', 2, 7,
  'Amigável e prático. Lembrar de novo logo depois do vencimento resolve.'),
 (3, '[{"dias":-5,"boleto":true,"pix":true},{"dias":-2,"boleto":false,"pix":true},{"dias":0,"boleto":false,"pix":true},{"dias":2,"boleto":false,"pix":true},{"dias":4,"boleto":false,"pix":true},{"dias":7,"boleto":true,"pix":true},{"dias":10,"boleto":false,"pix":true},{"dias":15,"boleto":true,"pix":true},{"dias":22,"boleto":false,"pix":true},{"dias":30,"boleto":true,"pix":true}]', 2, 9,
  'Direto e facilitador. Mostrar que o Pix resolve na hora e o que acontece se passar da data.'),
 (4, '[{"dias":-5,"boleto":true,"pix":true},{"dias":-3,"boleto":false,"pix":true},{"dias":-1,"boleto":false,"pix":true},{"dias":0,"boleto":false,"pix":true},{"dias":1,"boleto":false,"pix":true},{"dias":3,"boleto":false,"pix":true},{"dias":5,"boleto":false,"pix":true},{"dias":7,"boleto":true,"pix":true},{"dias":10,"boleto":false,"pix":true},{"dias":13,"boleto":false,"pix":true},{"dias":17,"boleto":true,"pix":true},{"dias":22,"boleto":false,"pix":true},{"dias":30,"boleto":true,"pix":true}]', 1, 12,
  'Firme e respeitoso. Chamar para conversar e combinar uma saída antes de acumular.')
on conflict (faixa) do nothing;

-- textos por modo e por aviso. Só o aprovado vai para cliente.
create table if not exists public.atend_cobranca_textos (
  id bigint generated always as identity primary key,
  faixa smallint not null check (faixa between 1 and 4),
  dias smallint not null check (dias between -30 and 180),
  situacao text not null default 'normal' check (situacao in ('normal', 'bloqueado')),
  texto text not null check (length(texto) between 20 and 700),
  origem text not null default 'ia' check (origem in ('ia', 'pessoa')),
  status text not null default 'rascunho' check (status in ('rascunho', 'aprovado', 'recusado')),
  criado_em timestamptz not null default now(), criado_por uuid,
  decidido_em timestamptz, decidido_por uuid
);
create index if not exists atend_cobranca_textos_uso on public.atend_cobranca_textos (faixa, dias, situacao) where status = 'aprovado';

-- o que a equipe combinou com um cliente: outro modo, sem aviso automático, ou "paga até dia X"
create table if not exists public.atend_cobranca_clientes (
  cliente_ixc_id text primary key,
  modo smallint check (modo between 0 and 4),                       -- 0 = sem aviso automático; nulo = pelo score
  combinado_ate date,
  obs text check (length(obs) <= 300),
  atualizado_em timestamptz not null default now(), atualizado_por uuid
);

do $$ declare t text; begin
  foreach t in array array['atend_cobranca_modos', 'atend_cobranca_textos', 'atend_cobranca_clientes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
