-- Reutiliza o cadastro MoviOne e restringe a lista inicial de telas na mesma transação.
-- Não permite criar um administrador. Qualquer falha reverte o cadastro inteiro.
create function public.ponto_cadastrar_usuario(p_nome text, p_email text, p_senha text, p_acesso text)
returns uuid
language plpgsql security invoker
set search_path = ''
as $$
declare
  novo uuid;
begin
  if public.is_admin() is not true then
    raise exception using errcode = '42501', message = 'Acesso restrito à administração.';
  end if;
  if p_acesso is null or p_acesso not in ('ver', 'editar') then
    raise exception 'Permissão inválida.';
  end if;
  if coalesce(length(btrim(p_nome)),0) = 0 or coalesce(btrim(p_email),'') !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'Confira o nome e o e-mail.';
  end if;
  if coalesce(length(p_senha),0) < 8 or octet_length(p_senha) > 72 then
    raise exception 'Confira o tamanho da senha.';
  end if;
  novo := public.admin_criar_usuario(lower(btrim(p_email)),p_senha,btrim(p_nome),
    case when p_acesso = 'editar' then 'operador' else 'visualizador' end);
  perform public.admin_set_modulos(novo, '["ponto"]'::jsonb, null::jsonb);
  return novo;
end;
$$;
revoke all on function public.ponto_cadastrar_usuario(text,text,text,text) from public, anon, authenticated;
grant execute on function public.ponto_cadastrar_usuario(text,text,text,text) to authenticated;

-- Remove somente o ponto, sem substituir a lista inteira ou reativar o padrão
-- de todas as telas. Se o ponto era a única tela, a lista deve ficar vazia.
create function public.ponto_revogar_acesso(p_id uuid)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
begin
  if public.is_admin() is not true then
    raise exception using errcode = '42501', message = 'Acesso restrito à administração.';
  end if;
  update public.perfis
     set modulos = modulos - 'ponto'::text,
         modulos_ver = case when jsonb_typeof(modulos_ver) = 'array'
                            then nullif(modulos_ver - 'ponto'::text, '[]'::jsonb)
                            else modulos_ver end
   where id = p_id and perfil in ('operador','visualizador')
     and jsonb_typeof(modulos) = 'array' and modulos ? 'ponto';
  return found;
end;
$$;
revoke all on function public.ponto_revogar_acesso(uuid) from public, anon, authenticated;
grant execute on function public.ponto_revogar_acesso(uuid) to authenticated;
