-- Veículos, etapa 4: resumo da auditoria mais legível no "Registro de alterações".
-- Valor com milhar e centavos (R$ 1.250,30 em vez de R$ 1250.3) e o nome do documento
-- (Licenciamento, Tacógrafo) em vez do código. Só substitui a função do gatilho (create or replace);
-- o gatilho e os registros antigos continuam como estão.
-- Aplicado no Supabase como movione_frota_auditoria_legivel.

create or replace function public.frota_auditar()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_reg jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_campos text;
  v_placa text;
  v_resumo text;
  v_email text;
  v_nome text;
begin
  if tg_op = 'UPDATE' then
    select string_agg(k, ', ' order by k) into v_campos
    from jsonb_object_keys(v_reg) k
    where k not in ('atualizado_em', 'atualizado_por', 'atualizado_por_nome')
      and (v_reg -> k) is distinct from (to_jsonb(old) -> k);
    if v_campos is null then return null; end if;
  end if;

  v_placa := case when tg_table_name = 'frota_veiculos' then v_reg ->> 'placa'
    else (select v.placa from public.frota_veiculos v where v.id = (v_reg ->> 'veiculo_id')::uuid) end;

  v_resumo := case tg_table_name
    when 'frota_veiculos' then concat_ws(' · ', v_placa, v_reg ->> 'modelo')
    when 'frota_lancamentos' then concat_ws(' · ',
      case v_reg ->> 'tipo' when 'abastecimento' then 'Abastecimento' when 'manutencao' then 'Manutenção' else 'Despesa' end,
      v_placa, to_char((v_reg ->> 'data')::date, 'DD/MM/YYYY'),
      'R$ ' || translate(to_char((v_reg ->> 'valor')::numeric, 'FM999,999,999,990.00'), ',.', '.,'),
      left(v_reg ->> 'descricao', 120),
      case when v_reg ->> 'origem' = 'movitec' then 'pelo moviTec' end)
    when 'frota_vencimentos' then concat_ws(' · ', case v_reg ->> 'tipo' when 'ipva' then 'IPVA' when 'licenciamento' then 'Licenciamento'
        when 'seguro' then 'Seguro' when 'cnh' then 'CNH' when 'vistoria' then 'Vistoria' when 'tacografo' then 'Tacógrafo' else 'Documento' end,
      nullif(btrim(v_reg ->> 'descricao'), ''), coalesce(v_placa, v_reg ->> 'condutor'),
      'vence ' || to_char((v_reg ->> 'vencimento')::date, 'DD/MM/YYYY'),
      case when v_reg ->> 'concluido_em' is not null then 'concluído' end)
    else concat_ws(' · ', 'Plano ' || (v_reg ->> 'servico'), v_placa)
  end;
  if v_campos is not null then v_resumo := v_resumo || ' · mudou: ' || v_campos; end if;

  if v_uid is not null then
    select p.email, nullif(btrim(p.nome), '') into v_email, v_nome from public.perfis p where p.id = v_uid;
    if v_nome is null then
      select nullif(btrim(t.nome), '') into v_nome from public.campo_tecnicos t where t.user_id = v_uid order by t.id limit 1;
    end if;
    v_nome := coalesce(v_nome, v_email);
  end if;

  insert into public.auditoria (usuario_id, usuario_nome, usuario_email, acao, modulo, registro_tabela, registro_id, detalhe)
  values (v_uid, coalesce(v_nome, 'Sistema'), v_email,
    case tg_op when 'INSERT' then 'criacao' when 'UPDATE' then 'alteracao' else 'exclusao' end,
    'Veículos', tg_table_name, v_reg ->> 'id', left(v_resumo, 500));
  return null;
end;
$$;
