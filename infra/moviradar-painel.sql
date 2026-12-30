-- Leitura exclusiva da API. A mesma revisão não exige descompactar dados.
create function public.moviradar_painel(p_revisao bigint) returns jsonb
language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object(
   'revisao',revisao,
   'coletando',coalesce(expira>now(),false),
   'ultima',case when revisao=p_revisao then to_jsonb(floor(extract(epoch from atualizado))::bigint)
                 else dados->'ultima' end,
   'estado',case when revisao is distinct from p_revisao then jsonb_build_object(
     'base',dados->'base','perfis',dados->'perfis','ultima',dados->'ultima',
     'falhas',dados->'falhas','desvios',dados->'desvios','trilhas',dados->'trilhas',
     'web',dados->'web','meta',dados->'meta',
     'alertas',jsonb_path_query_array(dados->'alertas','$[last - 49 to last]')
   ) end)
 from moviradar.estado where singleton
$$;
revoke execute on function public.moviradar_painel(bigint) from public,anon,authenticated;
grant execute on function public.moviradar_painel(bigint) to service_role;
