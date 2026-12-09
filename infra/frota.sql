-- Instalação do módulo Veículos no banco Supabase usado pelo MoviOne.
-- Executar pelo SQL Editor do projeto. O script é transacional e reaplicável.
begin;

create table if not exists public.frota_veiculos (
  id uuid primary key default gen_random_uuid(),
  placa varchar(20) not null unique check (placa ~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$'),
  modelo varchar(200) not null check (btrim(modelo) <> ''),
  marca varchar(200),
  ano integer check (ano between 1886 and 2100),
  km_inicial integer not null default 0 check (km_inicial >= 0),
  responsavel varchar(200),
  ativo boolean not null default true,
  observacoes varchar(2000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists public.frota_lancamentos (
  id uuid primary key default gen_random_uuid(),
  veiculo_id uuid not null references public.frota_veiculos(id) on delete restrict,
  tipo varchar(20) not null check (tipo in ('abastecimento', 'manutencao', 'despesa')),
  data date not null check (isfinite(data)),
  km integer check (km >= 0),
  descricao varchar(2000),
  fornecedor varchar(200),
  responsavel varchar(200),
  valor numeric(14,2) not null check (valor between 0 and 999999999999.99),
  combustivel varchar(200),
  litros numeric(12,3) check (litros > 0 and litros <= 999999999.999),
  preco_litro numeric(12,4) check (preco_litro > 0 and preco_litro <= 99999999.9999),
  categoria varchar(200),
  proxima_data date check (isfinite(proxima_data) and proxima_data >= data),
  proximo_km integer check (proximo_km >= 0 and (km is null or proximo_km >= km)),
  observacoes varchar(2000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint frota_abastecimento_dados check (
    case when tipo = 'abastecimento' then
      km is not null and nullif(btrim(combustivel), '') is not null
      and litros is not null and preco_litro is not null and valor > 0
      and valor = round(litros * preco_litro, 2)
    else combustivel is null and litros is null and preco_litro is null end
  ),
  constraint frota_servico_descrito check (
    tipo = 'abastecimento' or nullif(btrim(descricao), '') is not null
  ),
  constraint frota_previsao_manutencao check (
    tipo = 'manutencao' or (proxima_data is null and proximo_km is null)
  )
);
create index if not exists frota_lancamentos_veiculo_data_idx
  on public.frota_lancamentos (veiculo_id, data desc, id);

-- Converte placa antiga e Mercosul para a mesma representação antes da
-- verificação de unicidade. Os carimbos do banco permitem detectar edição concorrente.
create or replace function public.frota_preparar_registro()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'frota_veiculos' then
    new.placa := upper(regexp_replace(new.placa, '[-[:space:]]', '', 'g'));
  end if;
  if tg_op = 'INSERT' then
    new.criado_em := clock_timestamp();
    new.atualizado_em := new.criado_em;
  else
    if new.id is distinct from old.id then
      raise exception 'O identificador do registro de frota não pode ser alterado.';
    end if;
    new.criado_em := old.criado_em;
    new.atualizado_em := greatest(clock_timestamp(), old.atualizado_em + interval '1 microsecond');
  end if;
  return new;
end;
$$;

drop trigger if exists frota_preparar_veiculo on public.frota_veiculos;
create trigger frota_preparar_veiculo before insert or update on public.frota_veiculos
  for each row execute function public.frota_preparar_registro();

drop trigger if exists frota_preparar_lancamento on public.frota_lancamentos;
create trigger frota_preparar_lancamento before insert or update on public.frota_lancamentos
  for each row execute function public.frota_preparar_registro();

-- Usa a mesma linha de perfis que o MoviOne lê com a sessão autenticada.
-- modulos nulo = todas as telas do perfil. Com lista explícita, respeita o
-- acesso à tela frota e o "só ver" do operador em modulos_ver.
create or replace function public.frota_permitido(acao text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.perfis p
    where p.id = (select auth.uid()) and acao in ('ver', 'editar', 'excluir')
      and (
        p.perfil = 'admin'
        or (
          p.perfil in ('operador', 'visualizador')
          and (p.modulos is null or to_jsonb(p.modulos) ? 'frota')
          and (
            acao = 'ver'
            or (acao = 'editar' and p.perfil = 'operador'
                and (p.modulos is null or not coalesce(to_jsonb(p.modulos_ver) ? 'frota', false)))
          )
        )
      )
  );
$$;

revoke all on function public.frota_preparar_registro() from public, anon, authenticated;
revoke all on function public.frota_permitido(text) from public, anon;
grant execute on function public.frota_permitido(text) to authenticated;

-- Limita os privilégios padrão do projeto às operações protegidas por RLS.
do $$
declare
  tabela text;
begin
  foreach tabela in array array['frota_veiculos', 'frota_lancamentos'] loop
    execute format('alter table public.%I enable row level security', tabela);
    execute format('revoke all on table public.%I from public, anon, authenticated', tabela);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', tabela);

    execute format('drop policy if exists frota_leitura on public.%I', tabela);
    execute format('create policy frota_leitura on public.%I for select to authenticated
      using ((select public.frota_permitido(''ver'')))', tabela);
    execute format('drop policy if exists frota_insercao on public.%I', tabela);
    execute format('create policy frota_insercao on public.%I for insert to authenticated
      with check ((select public.frota_permitido(''editar'')))', tabela);
    execute format('drop policy if exists frota_edicao on public.%I', tabela);
    execute format('create policy frota_edicao on public.%I for update to authenticated
      using ((select public.frota_permitido(''editar'')))
      with check ((select public.frota_permitido(''editar'')))', tabela);
    execute format('drop policy if exists frota_exclusao on public.%I', tabela);
    execute format('create policy frota_exclusao on public.%I for delete to authenticated
      using ((select public.frota_permitido(''excluir'')))', tabela);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
