-- Anexos privados. A mesma atualização que consome o convite salva os arquivos.
alter table public.atend_vendas add column anexos jsonb
  check (anexos is null or (jsonb_typeof(anexos)='object' and octet_length(anexos::text)<=4050000));
