-- Complementa a estrutura instalada por infra/frota.sql.
begin;

alter table public.frota_veiculos
  add column if not exists centro_custo varchar(200);

alter table public.frota_lancamentos
  add column if not exists forma_pagamento varchar(200),
  add column if not exists referencia_documento varchar(200),
  add column if not exists tanque_cheio boolean
    check (tipo = 'abastecimento' or tanque_cheio is null);

notify pgrst, 'reload schema';
commit;
