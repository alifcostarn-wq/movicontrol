-- COMODATO DO MOVIONE → IXC (30/12/2026)
-- O que o técnico lança na OS (material e aparelho) vai para o comodato do contrato no IXC.
--
-- Como o IXC guarda (lido em 30/12, documentação em wikiapiprovedor.ixcsoft.com.br):
--   * cliente_contrato_comodato: a aba "Comodato" do contrato. Filtra e ordena por "movimento_produtos.*".
--   * su_oss_mov_comodato_wiz: a mesma coisa vista pela OS (id_oss_chamado). Só leitura.
--   * su_oss_mov_comodato_wiz_novo: INCLUI o comodato na OS. Não é lista: qualquer chamada tenta incluir.
--   * empréstimo = tipo S, situação E (emprestado) ou D (devolvido, com id_devolucao);
--     devolução = tipo E, situação B (baixa).
--   * a equipe sempre usou: preço de cadastro do produto (preco_base), unidade do produto, almoxarifado 1,
--     filial 1, classificação tributária 1, estoque S, fator 1. O IXC aceita saldo negativo.
--   * produto de tipo P (ONU e outros) leva o patrimônio; os de tipo O e C, não.
--   * de julho a dezembro de 2026 só houve devoluções: nenhum empréstimo foi lançado.

-- ---------- parte 1: saber o que já existe lá ----------
-- ixc_mov_id: o lançamento do IXC (movimento_produtos) que representa este comodato ou este material.
-- Quem tem o número nunca é enviado de novo.
alter table public.campo_comodato add column if not exists ixc_mov_id text;
alter table public.campo_os_pecas add column if not exists ixc_mov_id text;
create unique index if not exists campo_comodato_ixc_mov_uq on public.campo_comodato (ixc_mov_id) where ixc_mov_id is not null;
comment on column public.campo_comodato.ixc_mov_id is 'Lançamento do comodato no IXC (movimento_produtos.id). Preenchido = já está no IXC, não enviar.';
comment on column public.campo_os_pecas.ixc_mov_id is 'Lançamento deste material no comodato do IXC (movimento_produtos.id). Preenchido = já está no IXC, não enviar.';

-- os comodatos que vieram do IXC na carga de 09/12 já estão lá
update public.campo_comodato m set ixc_mov_id = x.id_movimento
  from public.ixc_patrimonio_comodato x
 where x.patrimonio_id = m.ixc_patrimonio_id and x.status = 'ok' and x.id_movimento is not null and m.ixc_mov_id is null;

-- o roteador mais emprestado pela equipe ficou fora da carga porque o saldo dele no IXC era negativo
insert into public.campo_estoque (nome, sku, ixc_produto_id, categoria, unidade, qtd_atual, qtd_minima, valor_unitario, escopo, ativo, serializado)
select 'ROTEADOR GREATEK GWR-1200AC', 'IXC-184', '184', 'Roteador', 'unid.', 0, 0, 0, 'cliente', true, false
 where not exists (select 1 from public.campo_estoque where sku = 'IXC-184');

-- ---------- parte 2: chave de liga/desliga ----------
-- 'desligado' (nada anda), 'teste' (só a OS de comodato_ixc_teste) e 'ativo'. Envio: api/_ixc_comodato.js
alter table public.ixc_sync_config add column if not exists comodato_ixc text not null default 'desligado';
alter table public.ixc_sync_config add column if not exists comodato_ixc_teste bigint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ixc_sync_config_comodato_ixc_check') then
    alter table public.ixc_sync_config add constraint ixc_sync_config_comodato_ixc_check check (comodato_ixc in ('desligado', 'teste', 'ativo'));
  end if;
end $$;
create index if not exists ixc_acoes_comodato_id on public.ixc_acoes ((resposta->>'id')) where acao = 'comodato' and status = 'feita';

-- ---------- parte 3: ações da fila ----------
alter table public.ixc_acoes
  drop constraint ixc_acoes_acao_check,
  add constraint ixc_acoes_acao_check check (acao = any (array['abrir', 'encaminhar', 'agendar', 'reagendamento', 'assumir', 'executar', 'fechar', 'localizacao', 'fibra_vinculo', 'comodato', 'comodato_devolver', 'comodato_apagar']::text[]));

-- ---------------------------------------------------------------------------
-- Parte 4: o que entra na fila sozinho e o que o escritório resolve
-- Regra (usuário, 29/12): tudo o que o técnico lança na OS, material e aparelho, vai para o comodato do
-- contrato no IXC. O que "já era do cliente" não vai. O instalado fora do estoque vai quando o escritório diz
-- qual item é (equip_fora_resolver cria o comodato). OS de estrutura (sem cliente) não vai.
-- Quem manda: api/_ixc_comodato.js, na rodada das OS, antes de fechar a OS no IXC.

-- devolver item de tipo P (patrimônio): o IXC não deixa pela API ("Alteração não permitida para produtos do tipo
-- PATRIMÔNIO", conferido em 30/12). Falso = a devolução espera a tela do IXC e a fila só confere se já voltou
alter table public.ixc_sync_config add column if not exists comodato_ixc_patrimonio boolean not null default false;
-- por onde o comodato entra no IXC: 'nao' = só pelo contrato (conferido em 29/12); 'um' = o próximo item vai pela OS
-- ainda aberta, uma vez, e volta sozinho para 'nao' (para conferir); 'sim' = pela OS primeiro
alter table public.ixc_sync_config add column if not exists comodato_ixc_pela_os text not null default 'nao'
  constraint ixc_sync_config_comodato_pela_os_ck check (comodato_ixc_pela_os in ('nao', 'um', 'sim'));
-- cada forma de item (simples, com patrimônio, tipo P sem patrimônio) é conferida no primeiro que vai:
-- 'ok' = entrou igual, os outros seguem; 'diferente' = entrou diferente, os outros são pela tela do IXC;
-- 'conferir' = a linha entrou certa, mas o patrimônio não ficou como "em comodato": os outros esperam
alter table public.ixc_sync_config add column if not exists comodato_ixc_formas jsonb not null default '{"simples":"ok"}'::jsonb;

create or replace function public._comodato_ixc_ligado()
returns boolean language sql stable security definer set search_path to 'public'
as $function$ select coalesce((select comodato_ixc <> 'desligado' from ixc_sync_config where id = 1), false) $function$;
revoke all on function public._comodato_ixc_ligado() from public, anon, authenticated;

-- aparelhos: cada comodato do MoviOne é uma linha no IXC; a devolução também
create or replace function public.trg_comodato_para_ixc()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_mov text;
begin
  -- nunca trava a OS nem o escritório: um problema aqui só vira aviso
  begin
    if TG_OP = 'INSERT' then
      -- ixc_contrato_id preenchido = veio do IXC na carga: já está lá
      if NEW.status is distinct from 'ativo' or NEW.ixc_mov_id is not null or NEW.ixc_contrato_id is not null or not _comodato_ixc_ligado() then return NEW; end if;
      insert into ixc_acoes (acao, os_id, ixc_os_id, ixc_cliente_id, dados, origem)
        values ('comodato', NEW.os_id, (select ixc_os_id from campo_os where id = NEW.os_id), (select ixc_id from clientes where id = NEW.cliente_id),
                jsonb_build_object('comodato_id', NEW.id), 'gatilho');
    elsif OLD.status = 'ativo' and NEW.status = 'devolvido' then
      -- foi mandado e o IXC não respondeu: o envio descobre se entrou (liga, e a devolução segue) ou cancela
      update ixc_acoes set status = 'pendente', tentativas = 0, erro = null
        where acao = 'comodato' and status in ('pendente', 'falhou') and dados->>'comodato_id' = NEW.id::text and dados ? 'tentou'
          and coalesce(dados->'tentou'->>'nao_foi', '') <> 'true' and coalesce(resposta->>'recusado', '') <> 'true' and resposta->>'id' is null;
      -- não foi, foi recusado ou entrou diferente: sai da fila; se o IXC deu um número, ele também é devolvido
      select max(resposta->>'id') into v_mov from ixc_acoes where acao = 'comodato' and status in ('pendente', 'falhou') and dados->>'comodato_id' = NEW.id::text;
      update ixc_acoes set status = 'feita', feita_em = now(), erro = null, resposta = coalesce(resposta, '{}'::jsonb) || jsonb_build_object('cancelada', 'devolvido antes de ir para o IXC')
        where acao = 'comodato' and status in ('pendente', 'falhou') and dados->>'comodato_id' = NEW.id::text
          and not (dados ? 'tentou' and coalesce(dados->'tentou'->>'nao_foi', '') <> 'true' and coalesce(resposta->>'recusado', '') <> 'true' and resposta->>'id' is null);
      v_mov := coalesce(NEW.ixc_mov_id, v_mov);
      if v_mov is not null and _comodato_ixc_ligado() then
        insert into ixc_acoes (acao, os_id, ixc_cliente_id, dados, origem)
          values ('comodato_devolver', NEW.os_id, (select ixc_id from clientes where id = NEW.cliente_id), jsonb_build_object('comodato_id', NEW.id, 'mov', v_mov), 'gatilho');
      end if;
    elsif OLD.ixc_mov_id is null and NEW.ixc_mov_id is not null and NEW.status = 'devolvido' and NEW.ixc_contrato_id is null and _comodato_ixc_ligado() then
      -- devolvido enquanto o empréstimo estava sendo enviado
      insert into ixc_acoes (acao, os_id, ixc_cliente_id, dados, origem)
        values ('comodato_devolver', NEW.os_id, (select ixc_id from clientes where id = NEW.cliente_id), jsonb_build_object('comodato_id', NEW.id, 'mov', NEW.ixc_mov_id), 'gatilho');
    end if;
  exception when others then
    raise warning 'trg_comodato_para_ixc (comodato %): %', NEW.id, sqlerrm;
  end;
  return NEW;
end;$function$;
revoke all on function public.trg_comodato_para_ixc() from public, anon, authenticated;
create or replace trigger campo_comodato_para_ixc after insert or update of status, ixc_mov_id on public.campo_comodato
  for each row execute function public.trg_comodato_para_ixc();

-- material (conector, cabo, parafuso...): a linha de peças da OS. Aparelho não: já entrou pelo comodato
create or replace function public.trg_os_peca_para_ixc()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_os text; v_cli text;
begin
  begin
    if NEW.ixc_mov_id is not null or coalesce(NEW.qtd, 0) <= 0 or not _comodato_ixc_ligado() then return NEW; end if;
    select ixc_os_id, nullif(trim(cliente_id), '') into v_os, v_cli from campo_os where id = NEW.os_id;
    if v_cli is null or v_cli !~ '^[1-9][0-9]{0,17}$' then return NEW; end if;
    if exists (select 1 from campo_comodato where os_id = NEW.os_id and peca_id = NEW.peca_id) then return NEW; end if;
    insert into ixc_acoes (acao, os_id, ixc_os_id, ixc_cliente_id, dados, origem)
      values ('comodato', NEW.os_id, v_os, (select ixc_id from clientes where id = v_cli::bigint), jsonb_build_object('os_peca_id', NEW.id), 'gatilho');
  exception when others then
    raise warning 'trg_os_peca_para_ixc (OS %): %', NEW.os_id, sqlerrm;
  end;
  return NEW;
end;$function$;
revoke all on function public.trg_os_peca_para_ixc() from public, anon, authenticated;
create or replace trigger campo_os_pecas_para_ixc after insert on public.campo_os_pecas
  for each row execute function public.trg_os_peca_para_ixc();

-- ---------- o escritório vê e resolve ----------
-- o que o IXC recusou, o que espera a tela do IXC e quantos ainda vão sozinhos
create or replace function public.comodato_ixc_pendencias()
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare r jsonb; v_itens jsonb;
begin
  perform public.exigir_escritorio();
  select coalesce(jsonb_agg(x order by x.id desc), '[]'::jsonb) into v_itens from (
    select a.id, a.acao, a.status, a.erro, a.criado_em, a.os_id, o.numero as os_numero, coalesce(o.ixc_os_numero, o.ixc_os_id) as os_ixc, coalesce(o.cliente, cl.nome) as cliente, cl.id as cliente_id,
           coalesce(a.dados->>'contrato', a.dados->'tentou'->>'contrato') as contrato,
           coalesce(e.nome, p.peca_nome, a.dados->>'item') as item, e.id as peca_id, coalesce(c.qtd, p.qtd) as qtd, coalesce(c.serial, c.mac, a.dados->>'codigo') as codigo,
           (e.id is not null and e.ixc_produto_id is null and coalesce(e.sku, '') !~ '^IXC-[1-9][0-9]*$') as falta_produto,
           case when a.erro ilike '%mais de um contrato%' then
             (select jsonb_agg(jsonb_build_object('id', k.ixc_id, 'plano', k.plano) order by k.ixc_id) from clientes_contratos k where k.cliente_id = cl.id and k.status_contrato = 'A') end as contratos
      from ixc_acoes a
      left join campo_comodato c on c.id = nullif(a.dados->>'comodato_id', '')::bigint
      left join campo_os_pecas p on p.id = nullif(a.dados->>'os_peca_id', '')::bigint
      left join campo_os o on o.id = a.os_id
      left join campo_estoque e on e.id = coalesce(c.peca_id, p.peca_id)
      left join clientes cl on cl.id = coalesce(c.cliente_id, case when trim(coalesce(o.cliente_id, '')) ~ '^[1-9][0-9]{0,17}$' then trim(o.cliente_id)::bigint end)
     where a.acao in ('comodato', 'comodato_devolver') and a.origem = 'gatilho' and coalesce(a.dados->>'dispensado', '') <> 'true'
       and (a.status = 'falhou' or (a.status = 'pendente' and a.dados ? 'verificar_apos'))
     order by a.id desc limit 200) x;
  select jsonb_build_object('modo', cfg.comodato_ixc, 'patrimonio', cfg.comodato_ixc_patrimonio, 'itens', v_itens,
      'na_fila', (select count(*) from ixc_acoes where acao in ('comodato', 'comodato_devolver') and origem = 'gatilho' and status = 'pendente' and not dados ? 'verificar_apos'),
      'produtos', case when exists (select 1 from jsonb_array_elements(v_itens) i where (i->>'falta_produto')::boolean) then
        -- um produto do IXC só pode ser de um item do MoviOne: a lista traz só os livres
        (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'nome', q.descricao) order by q.descricao), '[]'::jsonb) from ixc_produtos q
          where q.ativo and q.tipo <> 'S' and not exists (select 1 from campo_estoque u where u.ixc_produto_id = q.id or u.sku = 'IXC-' || q.id)) end)
    into r from ixc_sync_config cfg where cfg.id = 1;
  return r;
end;$function$;

-- tentar de novo (com o contrato escolhido, se for o caso) ou tirar da lista
create or replace function public.comodato_ixc_resolver(p_id bigint, p_contrato text default null, p_dispensar boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare a record; v_cli bigint;
begin
  perform public.exigir_escritorio();
  select * into a from ixc_acoes where id = p_id and acao in ('comodato', 'comodato_devolver') for update;
  if not found then raise exception 'Item não encontrado.'; end if;
  if a.status = 'feita' then return jsonb_build_object('ok', true, 'ja_feito', true); end if;
  if p_dispensar then
    update ixc_acoes set status = 'falhou', dados = (dados - 'verificar_apos') || jsonb_build_object('dispensado', true, 'dispensado_por', auth.uid(), 'dispensado_em', now()) where id = p_id;
    return jsonb_build_object('ok', true, 'dispensado', true);
  end if;
  if p_contrato is not null then
    v_cli := coalesce((select cliente_id from campo_comodato where id = nullif(a.dados->>'comodato_id', '')::bigint),
                      (select case when trim(coalesce(cliente_id, '')) ~ '^[1-9][0-9]{0,17}$' then trim(cliente_id)::bigint end from campo_os where id = a.os_id));
    if not exists (select 1 from clientes_contratos where cliente_id = v_cli and ixc_id = p_contrato and status_contrato = 'A') then raise exception 'Este contrato não é deste cliente ou não está ativo.'; end if;
  end if;
  -- revisto: antes de mandar outra vez, o envio procura o que alguém lançou à mão no IXC
  update ixc_acoes set status = 'pendente', tentativas = 0, erro = null,
         dados = (dados - 'verificar_apos' - 'dispensado') || jsonb_build_object('revisto', true) || case when p_contrato is not null then jsonb_build_object('contrato', p_contrato) else '{}'::jsonb end
   where id = p_id;
  return jsonb_build_object('ok', true);
end;$function$;

-- item criado no MoviOne: diz qual produto do IXC ele é, e o que estava parado por isso volta para a fila
create or replace function public.estoque_ligar_produto_ixc(p_peca_id bigint, p_produto text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_nome text; v_dono text; v_n integer;
begin
  perform public.exigir_escritorio();
  select descricao into v_nome from ixc_produtos where id = p_produto and tipo <> 'S';
  if not found then raise exception 'Este produto não existe no IXC.'; end if;
  select nome into v_dono from campo_estoque where (ixc_produto_id = p_produto or sku = 'IXC-' || p_produto) and id <> p_peca_id limit 1;
  if found then raise exception 'Este produto do IXC já é do item "%" do estoque.', v_dono; end if;
  update campo_estoque set ixc_produto_id = p_produto where id = p_peca_id;
  if not found then raise exception 'Item não encontrado no estoque.'; end if;
  update ixc_acoes a set status = 'pendente', tentativas = 0, erro = null, dados = a.dados || jsonb_build_object('revisto', true)
   where a.acao = 'comodato' and a.status = 'falhou' and a.erro ilike '%não está ligado a um produto%' and coalesce(a.dados->>'dispensado', '') <> 'true'
     and (exists (select 1 from campo_comodato c where c.id = nullif(a.dados->>'comodato_id', '')::bigint and c.peca_id = p_peca_id)
       or exists (select 1 from campo_os_pecas p where p.id = nullif(a.dados->>'os_peca_id', '')::bigint and p.peca_id = p_peca_id));
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'produto', v_nome, 'reenviados', v_n);
end;$function$;

revoke all on function public.comodato_ixc_pendencias() from public, anon;
revoke all on function public.comodato_ixc_resolver(bigint, text, boolean) from public, anon;
revoke all on function public.estoque_ligar_produto_ixc(bigint, text) from public, anon;
grant execute on function public.comodato_ixc_pendencias() to authenticated, service_role;
grant execute on function public.comodato_ixc_resolver(bigint, text, boolean) to authenticated, service_role;
grant execute on function public.estoque_ligar_produto_ixc(bigint, text) to authenticated, service_role;

create index if not exists ixc_acoes_comodato_pend on public.ixc_acoes (id) where acao in ('comodato', 'comodato_devolver') and status <> 'feita';
