-- ESTOQUE POR QUANTIDADE (30/12/2026)
-- O número de série que veio do IXC é um código de 5 letras gerado por ele: não está na
-- etiqueta do aparelho, então ninguém consegue "marcar qual unidade vai". Daqui em diante:
--   * o saldo por local é a verdade; o número de série é opcional;
--   * transferir, ajustar, dar saída e usar na OS levam sozinhos os códigos do IXC;
--   * ao instalar, o comodato fica com o código do IXC (para o IXC receber depois) e a
--     unidade ganha a série e o MAC de fábrica (da etiqueta ou da OLT);
--   * "0" no lugar do MAC deixa de virar equipamento;
--   * equipamento retirado do cliente é registrado na OS e espera o escritório dar entrada.

-- ---------- permissão ----------
-- "meu_perfil() not in (...)" não barra quem não tem perfil (nulo): os logins do aplicativo do
-- assinante passavam nas funções do estoque e em criar_tecnico_db (corrigida com coalesce).
create or replace function public.exigir_escritorio()
returns void language plpgsql stable security definer set search_path to 'public'
as $function$
begin
  if auth.uid() is not null and coalesce(public.meu_perfil(), '') not in ('admin', 'operador') then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;
end $function$;
revoke all on function public.exigir_escritorio() from public, anon;
grant execute on function public.exigir_escritorio() to authenticated, service_role;

alter table public.campo_estoque_serial add column if not exists serial_fabrica text;
comment on column public.campo_estoque_serial.serial_fabrica is
  'Série de fábrica (etiqueta ou OLT). Na carga do IXC, "serial" é só o código de patrimônio dele.';

alter table public.campo_os_equipamentos
  add column if not exists acao text not null default 'instalado',
  add column if not exists comodato_id bigint references public.campo_comodato(id) on delete set null,
  add column if not exists recebido_em timestamptz,
  add column if not exists recebido_por uuid,
  add column if not exists recebido_sub_id bigint references public.campo_sub_estoques(id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campo_os_equipamentos_acao_check') then
    alter table public.campo_os_equipamentos add constraint campo_os_equipamentos_acao_check check (acao in ('instalado', 'retirado'));
  end if;
end $$;
comment on column public.campo_os_equipamentos.acao is
  'instalado: ficou no cliente. retirado: o técnico trouxe; o escritório dá entrada (recebido_em).';

-- material de consumo que o IXC controla com patrimônio: aqui é por quantidade
update public.campo_estoque set serializado = false
 where serializado and ixc_produto_id in ('198', '199', '200', '203');   -- splitters 1/8, adaptador APC, caixa de emenda

-- ---------- apoio (só o banco usa) ----------
-- código de equipamento que serve para identificar ("0", "000000" e afins não servem)
create or replace function public._equip_codigo(p text)
returns text language sql immutable set search_path to 'public'
as $function$
  select case when length(x) < 5 or x ~ '^(.)\1+$' or x ~ '^0?12345(67?8?9?0?)?$' then null else upper(trim(p)) end
    from (select upper(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g')) x) t
$function$;

-- a unidade só tem o código do IXC (ninguém leu a etiqueta): vale qualquer uma
create or replace function public._serie_so_ixc(s public.campo_estoque_serial)
returns boolean language sql immutable set search_path to 'public'
as $function$ select s.ixc_patrimonio_id is not null and s.mac is null and s.serial_fabrica is null $function$;

-- leva p_qtd unidades de um local para outro (ou para "baixado"). As marcadas vão primeiro; o
-- resto sai das que só têm o código do IXC ou das que não têm número. Chamar ANTES de mexer no saldo.
create or replace function public._estoque_mover_series(p_peca_id bigint, p_sub bigint, p_qtd integer, p_marcados text[], p_status text, p_sub_destino bigint)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_marc text[]; v_n integer := 0; v_saldo integer; v_lidos integer; v_resto integer; v_livres integer;
begin
  if not coalesce((select serializado from campo_estoque where id = p_peca_id), false) then return; end if;
  v_marc := array(select distinct upper(trim(m)) from unnest(coalesce(p_marcados, '{}'::text[])) m where nullif(trim(coalesce(m, '')), '') is not null);
  if cardinality(v_marc) > p_qtd then
    raise exception 'Há % números de série marcados para uma quantidade de %.', cardinality(v_marc), p_qtd;
  end if;
  if cardinality(v_marc) > 0 then
    update campo_estoque_serial set sub_estoque_id = p_sub_destino, status = p_status, updated_at = now()
     where peca_id = p_peca_id and sub_estoque_id = p_sub and status = 'disponivel' and upper(serial) = any (v_marc);
    get diagnostics v_n = row_count;
    if v_n <> cardinality(v_marc) then raise exception 'Algum número de série não está disponível na origem.'; end if;
  end if;
  v_resto := p_qtd - v_n;
  if v_resto <= 0 then return; end if;
  select coalesce(max(qtd), 0) into v_saldo from campo_estoque_saldo where peca_id = p_peca_id and sub_estoque_id = p_sub;
  select count(*) into v_lidos from campo_estoque_serial s
   where s.peca_id = p_peca_id and s.sub_estoque_id = p_sub and s.status = 'disponivel' and not _serie_so_ixc(s);
  v_livres := greatest(0, v_saldo - v_n - v_lidos);
  if v_resto > v_livres then
    raise exception 'Marque mais % número(s) de série: as unidades que sobram neste local já têm a etiqueta lida.', v_resto - v_livres;
  end if;
  update campo_estoque_serial set sub_estoque_id = p_sub_destino, status = p_status, updated_at = now()
   where id in (select s.id from campo_estoque_serial s
                 where s.peca_id = p_peca_id and s.sub_estoque_id = p_sub and s.status = 'disponivel' and _serie_so_ixc(s)
                 order by s.id limit v_resto);
end $function$;

-- liga ao comodato a unidade que foi para o cliente: a da etiqueta/OLT ou, se ninguém leu, uma que
-- só tem o código do IXC no mesmo local (ela ganha a série e o MAC de fábrica)
create or replace function public._estoque_serie_comodato(p_comodato_id bigint, p_peca_id bigint, p_sub bigint, p_serial text, p_mac text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_sn text := nullif(regexp_replace(upper(coalesce(_equip_codigo(p_serial), '')), '[^0-9A-Z]', '', 'g'), '');
  v_mac text := nullif(regexp_replace(upper(coalesce(_equip_codigo(p_mac), '')), '[^0-9A-Z]', '', 'g'), '');
  v_id bigint; v_pat text;
begin
  if v_sn is not null or v_mac is not null then
    select s.id into v_id from campo_estoque_serial s
     where s.peca_id = p_peca_id and s.status = 'disponivel'
       and (   (v_sn is not null and v_sn in (regexp_replace(upper(s.serial), '[^0-9A-Z]', '', 'g'), regexp_replace(upper(coalesce(s.serial_fabrica, '')), '[^0-9A-Z]', '', 'g')))
            or (v_mac is not null and v_mac = regexp_replace(upper(coalesce(s.mac, '')), '[^0-9A-Z]', '', 'g')))
     order by (s.sub_estoque_id is not distinct from p_sub) desc, s.id limit 1;
  end if;
  if v_id is null then
    select s.id into v_id from campo_estoque_serial s
     where s.peca_id = p_peca_id and s.status = 'disponivel' and s.sub_estoque_id = p_sub and _serie_so_ixc(s)
     order by s.id limit 1;
  end if;
  if v_id is null then return; end if;
  update campo_estoque_serial s
     set status = 'comodato', comodato_id = p_comodato_id, updated_at = now(),
         serial_fabrica = coalesce(s.serial_fabrica, case when v_sn is distinct from regexp_replace(upper(s.serial), '[^0-9A-Z]', '', 'g') then _equip_codigo(p_serial) end),
         mac = coalesce(s.mac, _equip_codigo(p_mac))
   where s.id = v_id returning s.ixc_patrimonio_id into v_pat;
  if v_pat is not null then
    update campo_comodato set ixc_patrimonio_id = v_pat where id = p_comodato_id and ixc_patrimonio_id is null;
  end if;
end $function$;

revoke all on function public._equip_codigo(text) from public, anon, authenticated;
revoke all on function public._serie_so_ixc(public.campo_estoque_serial) from public, anon, authenticated;
revoke all on function public._estoque_mover_series(bigint, bigint, integer, text[], text, bigint) from public, anon, authenticated;
revoke all on function public._estoque_serie_comodato(bigint, bigint, bigint, text, text) from public, anon, authenticated;

-- ---------- escritório ----------
create or replace function public.transferir_estoque_v2(p_peca_id bigint, p_sub_origem bigint, p_sub_destino bigint, p_qtd integer, p_motivo text default null::text, p_seriais text[] default null::text[])
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_saldo integer;
begin
  perform public.exigir_escritorio();
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade inválida.'; end if;
  if p_sub_origem = p_sub_destino then raise exception 'Origem e destino iguais.'; end if;
  select qtd into v_saldo from campo_estoque_saldo
    where peca_id=p_peca_id and sub_estoque_id=p_sub_origem for update;
  if v_saldo is null or v_saldo < p_qtd then raise exception 'Saldo insuficiente na origem.'; end if;
  perform _estoque_mover_series(p_peca_id, p_sub_origem, p_qtd, p_seriais, 'disponivel', p_sub_destino);
  update campo_estoque_saldo set qtd=qtd-p_qtd, updated_at=now()
    where peca_id=p_peca_id and sub_estoque_id=p_sub_origem;
  insert into campo_estoque_saldo(peca_id,sub_estoque_id,qtd)
    values(p_peca_id,p_sub_destino,p_qtd)
    on conflict (peca_id,sub_estoque_id)
      do update set qtd=campo_estoque_saldo.qtd+excluded.qtd, updated_at=now();
  insert into campo_estoque_mov(peca_id,tipo,qtd,sub_origem_id,sub_destino_id,motivo,custo_unitario)
    values(p_peca_id,'transferencia',p_qtd,p_sub_origem,p_sub_destino,p_motivo,_custo_peca(p_peca_id));
end;$function$;

create or replace function public.saida_estoque(p_peca_id bigint, p_sub_estoque_id bigint, p_qtd integer, p_tipo_saida text, p_motivo text, p_seriais text[] default null::text[])
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_saldo integer;
begin
  perform public.exigir_escritorio();
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade inválida.'; end if;
  if coalesce(trim(p_motivo),'') = '' then raise exception 'Motivo é obrigatório em saídas.'; end if;
  select qtd into v_saldo from campo_estoque_saldo
    where peca_id=p_peca_id and sub_estoque_id=p_sub_estoque_id for update;
  if v_saldo is null or v_saldo < p_qtd then raise exception 'Saldo insuficiente no local.'; end if;
  perform _estoque_mover_series(p_peca_id, p_sub_estoque_id, p_qtd, p_seriais, 'baixado', null);
  update campo_estoque_saldo set qtd=qtd-p_qtd, updated_at=now()
    where peca_id=p_peca_id and sub_estoque_id=p_sub_estoque_id;
  insert into campo_estoque_mov(peca_id,tipo,qtd,sub_origem_id,motivo,custo_unitario)
    values(p_peca_id,'saida',p_qtd,p_sub_estoque_id, '['||p_tipo_saida||'] '||p_motivo, _custo_peca(p_peca_id));
end;$function$;

create or replace function public.ajuste_estoque(p_peca_id bigint, p_sub_estoque_id bigint, p_novo_saldo integer, p_motivo text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_atual integer; v_delta integer; v_linhas integer; v_ixc integer;
begin
  perform public.exigir_escritorio();
  if p_novo_saldo is null or p_novo_saldo < 0 then raise exception 'Saldo não pode ser negativo.'; end if;
  if coalesce(trim(p_motivo),'') = '' then raise exception 'Justificativa é obrigatória em ajustes.'; end if;
  select qtd into v_atual from campo_estoque_saldo
    where peca_id=p_peca_id and sub_estoque_id=p_sub_estoque_id for update;
  v_atual := coalesce(v_atual, 0);
  v_delta := p_novo_saldo - v_atual;
  if v_delta = 0 then return; end if;
  -- contou menos: os códigos do IXC que sobram saem junto; etiqueta lida precisa de Saída (dizer qual)
  if v_delta < 0 and coalesce((select serializado from campo_estoque where id = p_peca_id), false) then
    select count(*), count(*) filter (where _serie_so_ixc(s)) into v_linhas, v_ixc from campo_estoque_serial s
     where s.peca_id = p_peca_id and s.sub_estoque_id = p_sub_estoque_id and s.status = 'disponivel';
    if v_linhas > p_novo_saldo then
      if v_linhas - p_novo_saldo > v_ixc then
        raise exception 'Este local tem % aparelho(s) com a etiqueta lida. Use a Saída e marque quais saíram.', v_linhas - v_ixc;
      end if;
      update campo_estoque_serial set status = 'baixado', sub_estoque_id = null, updated_at = now()
       where id in (select s.id from campo_estoque_serial s
                     where s.peca_id = p_peca_id and s.sub_estoque_id = p_sub_estoque_id and s.status = 'disponivel' and _serie_so_ixc(s)
                     order by s.id desc limit v_linhas - p_novo_saldo);
    end if;
  end if;
  insert into campo_estoque_saldo(peca_id,sub_estoque_id,qtd)
    values(p_peca_id,p_sub_estoque_id,p_novo_saldo)
    on conflict (peca_id,sub_estoque_id) do update set qtd=p_novo_saldo, updated_at=now();
  insert into campo_estoque_mov(peca_id,tipo,qtd,sub_origem_id,sub_destino_id,motivo,custo_unitario)
    values(p_peca_id,'ajuste',abs(v_delta),
      case when v_delta<0 then p_sub_estoque_id else null end,
      case when v_delta>0 then p_sub_estoque_id else null end,
      '['||(case when v_delta>0 then '+' else '' end)||v_delta||'] '||p_motivo, _custo_peca(p_peca_id));
end;$function$;

-- entrada: o número de série é opcional (as unidades sem número entram pela quantidade)
create or replace function public.entrada_estoque_v2(p_peca_id bigint, p_sub_estoque_id bigint, p_qtd integer, p_custo_unitario numeric default null::numeric, p_motivo text default null::text, p_seriais jsonb default null::jsonb)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_total integer; v_medio numeric; v_ser jsonb; v_sn text; v_mac text; v_n integer := 0;
begin
  perform public.exigir_escritorio();
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade inválida.'; end if;

  if jsonb_typeof(p_seriais) = 'array' then
    for v_ser in select * from jsonb_array_elements(p_seriais) loop
      v_sn := nullif(upper(trim(coalesce(v_ser->>'serial', ''))), '');
      v_mac := nullif(upper(trim(coalesce(v_ser->>'mac', ''))), '');
      if v_sn is null and v_mac is null then continue; end if;
      v_n := v_n + 1;
      if v_n > p_qtd then raise exception 'Há mais números de série do que a quantidade informada (%).', p_qtd; end if;
      insert into campo_estoque_serial(peca_id, serial, mac, sub_estoque_id, status)
        values(p_peca_id, coalesce(v_sn, v_mac), v_mac, p_sub_estoque_id, 'disponivel');
    end loop;
  end if;

  insert into campo_estoque_saldo(peca_id,sub_estoque_id,qtd)
    values(p_peca_id,p_sub_estoque_id,p_qtd)
    on conflict (peca_id,sub_estoque_id)
      do update set qtd=campo_estoque_saldo.qtd+excluded.qtd, updated_at=now();

  insert into campo_estoque_mov(peca_id,tipo,qtd,sub_destino_id,motivo,custo_unitario)
    values(p_peca_id,'entrada',p_qtd,p_sub_estoque_id,p_motivo,p_custo_unitario);

  -- custo médio ponderado em campo_estoque.valor_unitario
  if p_custo_unitario is not null and p_custo_unitario > 0 then
    select coalesce(sum(qtd),0) into v_total from campo_estoque_saldo where peca_id=p_peca_id;
    select valor_unitario into v_medio from campo_estoque where id=p_peca_id;
    -- v_total já inclui a entrada; média ponderada: ((total-qtd)*medio + qtd*custo)/total
    if v_total > 0 then
      update campo_estoque
        set valor_unitario = round(((v_total - p_qtd) * coalesce(v_medio,0) + p_qtd * p_custo_unitario) / v_total, 4)
        where id=p_peca_id;
    end if;
  end if;
end;$function$;

-- Compras: a nota também aceita aparelho sem número de série (o resto da função não muda)
do $m$
declare d text; n text;
begin
  d := pg_get_functiondef('public.compras_entrada_registrar(jsonb)'::regprocedure);
  n := regexp_replace(d, 'if coalesce\(v_serz, false\) and v_ser is null then\s+raise exception [^;]+;\s+end if;', '-- número de série é opcional', '');
  if n = d and d !~ 'número de série é opcional' then raise exception 'trecho 1 não encontrado'; end if;
  d := n;
  n := replace(d, 'if jsonb_array_length(v_ser) <> v_qtd then', 'if jsonb_array_length(v_ser) > v_qtd then');
  if n = d and d !~ 'jsonb_array_length\(v_ser\) > v_qtd' then raise exception 'trecho 2 não encontrado'; end if;
  n := replace(n, 'Informe % número(s) de série para "%" (veio %).', 'Vieram % unidade(s) de "%", mas há % números de série.');
  execute n;
end $m$;

-- ---------- comodato ----------
create or replace function public.adicionar_comodato_manual(p_cliente_id bigint, p_peca_id bigint, p_sub_origem_id bigint, p_qtd integer default 1, p_serial text default null::text, p_mac text default null::text, p_modelo text default null::text, p_tecnico_id bigint default null::bigint)
returns bigint language plpgsql security definer set search_path to 'public'
as $function$
declare v_saldo integer; v_id bigint; v_i integer;
begin perform public.exigir_equipe();
  if p_qtd is null or p_qtd <= 0 then raise exception 'Quantidade deve ser maior que zero.'; end if;
  select qtd into v_saldo from campo_estoque_saldo
    where peca_id = p_peca_id and sub_estoque_id = p_sub_origem_id for update;
  if v_saldo is null or v_saldo < p_qtd then
    raise exception 'Saldo insuficiente no estoque de origem (disponível: %).', coalesce(v_saldo, 0);
  end if;
  update campo_estoque_saldo set qtd = qtd - p_qtd, updated_at = now()
    where peca_id = p_peca_id and sub_estoque_id = p_sub_origem_id;
  -- tipo 'saida' (e não 'consumo_os') para não disparar o comodato automático
  insert into campo_estoque_mov (peca_id, tipo, qtd, sub_origem_id, tecnico_id, motivo, custo_unitario)
    values (p_peca_id, 'saida', p_qtd, p_sub_origem_id, p_tecnico_id, 'Comodato manual - cliente #' || p_cliente_id, _custo_peca(p_peca_id));
  insert into campo_comodato (cliente_id, peca_id, tecnico_id, qtd, serial, mac, modelo)
    values (p_cliente_id, p_peca_id, p_tecnico_id, p_qtd, p_serial, p_mac, p_modelo)
    returning id into v_id;
  -- a unidade sai do estoque junto com o equipamento
  for v_i in 1..p_qtd loop
    perform _estoque_serie_comodato(v_id, p_peca_id, p_sub_origem_id, case when v_i = 1 then p_serial end, case when v_i = 1 then p_mac end);
  end loop;
  return v_id;
end;$function$;

create or replace function public.devolver_comodato(p_comodato_id bigint, p_sub_destino_id bigint, p_motivo text default null::text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_com record; v_n integer; v_cod text;
begin perform public.exigir_equipe();
  select * into v_com from campo_comodato where id = p_comodato_id for update;
  if not found then raise exception 'Comodato não encontrado.'; end if;
  if v_com.status = 'devolvido' then raise exception 'Este equipamento já foi devolvido.'; end if;
  update campo_comodato set status='devolvido', data_devolucao=now(),
    devolvido_para_sub_id=p_sub_destino_id, motivo_devolucao=p_motivo
    where id = p_comodato_id;
  insert into campo_estoque_saldo (peca_id, sub_estoque_id, qtd)
    values (v_com.peca_id, p_sub_destino_id, v_com.qtd)
    on conflict (peca_id, sub_estoque_id) do update set qtd = campo_estoque_saldo.qtd + excluded.qtd, updated_at = now();
  update campo_estoque_serial set status='disponivel', sub_estoque_id=p_sub_destino_id, comodato_id=null, updated_at=now()
    where comodato_id = p_comodato_id;
  get diagnostics v_n = row_count;
  -- aparelho com série ou MAC conhecidos que não tinha linha no estoque passa a ter: não perde a identidade
  v_cod := coalesce(_equip_codigo(v_com.serial), _equip_codigo(v_com.mac));
  if v_n = 0 and v_com.qtd = 1 and v_cod is not null and coalesce((select serializado from campo_estoque where id = v_com.peca_id), false) then
    insert into campo_estoque_serial (peca_id, serial, mac, sub_estoque_id, status)
      values (v_com.peca_id, v_cod, _equip_codigo(v_com.mac), p_sub_destino_id, 'disponivel')
      on conflict (serial) do nothing;
  end if;
  insert into campo_estoque_mov (peca_id, tipo, qtd, sub_destino_id, motivo, custo_unitario)
    values (v_com.peca_id, 'entrada', v_com.qtd, p_sub_destino_id,
      -- sempre com o nome do movimento: sem ele o painel contava a devolução como compra
      'Devolução de comodato #' || p_comodato_id || coalesce(' · ' || nullif(trim(p_motivo), ''), ''), _custo_peca(v_com.peca_id));
end;$function$;

-- ---------- fechamento da OS ----------
create or replace function public.fn_comodato_auto_consumo()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_cliente_id bigint; v_os record; v_eq record; v_i integer; v_com bigint; v_n integer; v_ok integer := 0; v_qtd integer := greatest(coalesce(NEW.qtd,1),1);
begin
  if NEW.tipo <> 'consumo_os' or NEW.os_id is null then return NEW; end if;
  select * into v_os from campo_os where id = NEW.os_id;
  if not found then return NEW; end if;
  if v_os.cliente_id is null or trim(v_os.cliente_id) in ('', '0') then
    -- OS de estrutura (sem cliente): o equipamento fica na rede e não vira comodato. A unidade sai do
    -- estoque (baixada): a da etiqueta lida ou uma que só tem o código do IXC.
    -- Nunca trava a finalização: se der erro aqui, só registra o aviso.
    begin
      for v_eq in
        select e.mac, e.serial from campo_os_equipamentos e
         where e.os_id = NEW.os_id and e.peca_id = NEW.peca_id and e.acao = 'instalado'
           and (e.serial is not null or e.mac is not null)
         order by e.id
      loop
        update campo_estoque_serial set status = 'baixado', sub_estoque_id = null, updated_at = now()
         where id = (select s.id from campo_estoque_serial s
                      where s.peca_id = NEW.peca_id and s.status = 'disponivel'
                        and ((v_eq.serial is not null and upper(v_eq.serial) in (upper(s.serial), upper(s.serial_fabrica)))
                          or (v_eq.mac is not null and upper(coalesce(s.mac,'')) = upper(v_eq.mac)))
                      order by (s.sub_estoque_id is not distinct from NEW.sub_origem_id) desc, s.id
                      limit 1);
        get diagnostics v_n = row_count;
        v_ok := v_ok + v_n;
      end loop;
      if v_ok < v_qtd then
        update campo_estoque_serial set status = 'baixado', sub_estoque_id = null, updated_at = now()
         where id in (select s.id from campo_estoque_serial s
                       where s.peca_id = NEW.peca_id and s.sub_estoque_id = NEW.sub_origem_id and s.status = 'disponivel' and _serie_so_ixc(s)
                       order by s.id limit v_qtd - v_ok);
      end if;
    exception when others then
      raise warning 'fn_comodato_auto_consumo (OS % de estrutura): %', NEW.os_id, sqlerrm;
    end;
    return NEW;
  end if;
  begin v_cliente_id := v_os.cliente_id::bigint;
  exception when others then return NEW; end;
  if not exists (select 1 from clientes where id = v_cliente_id) then return NEW; end if;
  if not (public._peca_e_equipamento(NEW.peca_id)
          or exists (select 1 from campo_os_equipamentos where os_id = NEW.os_id and peca_id = NEW.peca_id and acao = 'instalado')) then
    return NEW;
  end if;

  for v_i in 1..v_qtd loop
    select e.mac, e.serial, e.modelo into v_eq
      from campo_os_equipamentos e
     where e.os_id = NEW.os_id and e.acao = 'instalado' and (e.peca_id = NEW.peca_id or e.peca_id is null)
       and not exists (select 1 from campo_comodato c
                        where c.os_id = NEW.os_id
                          and coalesce(c.mac,'') = coalesce(e.mac,'')
                          and coalesce(c.serial,'') = coalesce(e.serial,''))
     order by (e.peca_id = NEW.peca_id) desc nulls last, e.id
     limit 1;
    insert into campo_comodato (cliente_id, peca_id, os_id, tecnico_id, qtd, serial, mac, modelo)
      values (v_cliente_id, NEW.peca_id, NEW.os_id, NEW.tecnico_id, 1, v_eq.serial, v_eq.mac, v_eq.modelo)
      returning id into v_com;
    -- a unidade que saiu do estoque: um problema aqui não pode travar a OS
    begin
      perform _estoque_serie_comodato(v_com, NEW.peca_id, NEW.sub_origem_id, v_eq.serial, v_eq.mac);
    exception when others then
      raise warning 'fn_comodato_auto_consumo (OS %): %', NEW.os_id, sqlerrm;
    end;
  end loop;
  return NEW;
end;$function$;

create or replace function public.fn_os_equip_completa_comodato()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if NEW.acao <> 'instalado' or (NEW.mac is null and NEW.serial is null) then return NEW; end if;
  update campo_comodato set mac = NEW.mac, serial = NEW.serial, modelo = coalesce(modelo, NEW.modelo)
   where id = (select id from campo_comodato
                where os_id = NEW.os_id and mac is null and serial is null
                  and (NEW.peca_id is null or peca_id = NEW.peca_id)
                order by id limit 1);
  return NEW;
end;$function$;

create or replace function public.finalizar_os_estoque(p_os_id bigint, p_pecas jsonb default '[]'::jsonb, p_equip jsonb default '[]'::jsonb, p_chave text default null::text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_tec_id bigint; v_sub_id bigint; v_e jsonb; v_it record; v_saldo integer; v_nome text; v_chave text; v_cli text;
  v_mac text; v_sn text; v_mod text; v_peca bigint; v_acao text; v_com bigint; v_com_peca bigint;
  v_n_eq integer := 0; v_n_baixa integer := 0;
begin perform public.exigir_equipe();
  select id into v_tec_id from campo_tecnicos where user_id = auth.uid();
  if v_tec_id is null then raise exception 'Usuário não é um técnico.'; end if;
  -- trava a OS: dois toques seguidos no botão esperam um pelo outro
  select fin_chave, cliente_id into v_chave, v_cli from campo_os where id = p_os_id and tecnico_id = v_tec_id for update;
  if not found then raise exception 'OS não pertence a este técnico.'; end if;
  if p_chave is not null then
    if v_chave = p_chave then return jsonb_build_object('ja_registrado', true); end if;
  elsif exists (select 1 from campo_os_equipamentos where os_id = p_os_id)
     or exists (select 1 from campo_estoque_mov where os_id = p_os_id and tipo = 'consumo_os') then
    return jsonb_build_object('ja_registrado', true);
  end if;
  select id into v_sub_id from campo_sub_estoques
    where tipo = 'tecnico' and tecnico_id = v_tec_id and ativo = true limit 1;

  -- 1) equipamentos primeiro: o comodato automático pega o MAC/série deles
  for v_e in select * from jsonb_array_elements(coalesce(p_equip, '[]'::jsonb)) loop
    v_acao := case when v_e->>'acao' = 'retirado' then 'retirado' else 'instalado' end;
    v_mac := _equip_codigo(v_e->>'mac');
    v_sn := _equip_codigo(v_e->>'serial');
    v_mod := nullif(trim(coalesce(v_e->>'modelo','')),'');
    v_peca := nullif(v_e->>'peca_id','')::bigint;
    v_com := null;
    if v_acao = 'retirado' and coalesce(v_e->>'comodato_id','') ~ '^[0-9]+$' then
      select c.id, c.peca_id into v_com, v_com_peca from campo_comodato c
       where c.id = (v_e->>'comodato_id')::bigint and c.status = 'ativo' and c.cliente_id::text = trim(coalesce(v_cli,''));
      if v_com is not null then v_peca := v_com_peca; end if;
    end if;
    -- "0" no MAC, sem mais nada, não é equipamento
    if v_mac is null and v_sn is null and v_peca is null and v_mod is null then continue; end if;
    insert into campo_os_equipamentos (os_id, mac, serial, modelo, peca_id, tecnico_id, acao, comodato_id)
      values (p_os_id, v_mac, v_sn, v_mod, v_peca, v_tec_id, v_acao, v_com);
    v_n_eq := v_n_eq + 1;
  end loop;

  -- 2) baixa: peças avulsas + uma unidade por equipamento instalado ligado a uma peça
  for v_it in
    select peca_id, sum(qtd)::int qtd from (
      select nullif(x->>'peca_id','')::bigint peca_id, (x->>'qtd')::int qtd from jsonb_array_elements(coalesce(p_pecas,'[]'::jsonb)) x
      union all
      select nullif(x->>'peca_id','')::bigint, 1 from jsonb_array_elements(coalesce(p_equip,'[]'::jsonb)) x where coalesce(x->>'acao','') <> 'retirado'
    ) t where peca_id is not null and coalesce(qtd,0) > 0
    group by peca_id order by peca_id
  loop
    if v_sub_id is null then raise exception 'Você não tem estoque atribuído. Fale com o escritório.'; end if;
    select qtd into v_saldo from campo_estoque_saldo
      where peca_id = v_it.peca_id and sub_estoque_id = v_sub_id for update;
    select nome into v_nome from campo_estoque where id = v_it.peca_id;
    if v_saldo is null or v_saldo < v_it.qtd then
      raise exception 'Saldo insuficiente de % no seu estoque (tem %, usou %).', coalesce(v_nome,'peça'), coalesce(v_saldo,0), v_it.qtd;
    end if;
    update campo_estoque_saldo set qtd = qtd - v_it.qtd, updated_at = now()
      where peca_id = v_it.peca_id and sub_estoque_id = v_sub_id;
    insert into campo_estoque_mov (peca_id, tipo, qtd, sub_origem_id, os_id, tecnico_id, motivo, custo_unitario)
      values (v_it.peca_id, 'consumo_os', v_it.qtd, v_sub_id, p_os_id, v_tec_id, 'Consumo na OS #'||p_os_id, _custo_peca(v_it.peca_id));
    insert into campo_os_pecas (os_id, peca_id, peca_nome, qtd, sub_estoque_id)
      values (p_os_id, v_it.peca_id, v_nome, v_it.qtd, v_sub_id);
    v_n_baixa := v_n_baixa + v_it.qtd;
  end loop;
  if p_chave is not null then update campo_os set fin_chave = p_chave where id = p_os_id; end if;
  return jsonb_build_object('equipamentos', v_n_eq, 'baixas', v_n_baixa);
end;$function$;

-- ---------- retirada: o escritório dá entrada no que o técnico trouxe ----------
-- Aparelho do comodato: devolve o comodato. Aparelho que não estava no sistema: entra como 1 unidade
-- do item escolhido, já com a série ou o MAC. Sem local escolhido vai para o Principal.
create or replace function public.equip_retirado_receber(p_id bigint, p_sub_destino bigint, p_peca_id bigint default null, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_r record; v_peca bigint; v_mot text; v_cod text; v_num text;
begin
  perform public.exigir_escritorio();
  select e.*, o.numero into v_r from campo_os_equipamentos e join campo_os o on o.id = e.os_id where e.id = p_id for update of e;
  if not found then raise exception 'Equipamento não encontrado.'; end if;
  if v_r.acao <> 'retirado' then raise exception 'Este equipamento não foi retirado.'; end if;
  if v_r.recebido_em is not null then raise exception 'Este equipamento já entrou no estoque.'; end if;
  if not exists (select 1 from campo_sub_estoques where id = p_sub_destino and ativo is not false) then raise exception 'Escolha o local.'; end if;
  v_num := lpad(coalesce(v_r.numero, v_r.os_id)::text, 4, '0');
  v_mot := 'Retirada na OS #' || v_num || coalesce(' · ' || nullif(trim(left(coalesce(p_motivo,''), 200)), ''), '');
  if v_r.comodato_id is not null and exists (select 1 from campo_comodato where id = v_r.comodato_id and status = 'ativo') then
    v_peca := (select peca_id from campo_comodato where id = v_r.comodato_id);
    perform devolver_comodato(v_r.comodato_id, p_sub_destino, v_mot);
  else
    v_peca := coalesce(p_peca_id, v_r.peca_id);
    if v_peca is null or not exists (select 1 from campo_estoque where id = v_peca) then raise exception 'Escolha qual item do estoque é este aparelho.'; end if;
    insert into campo_estoque_saldo (peca_id, sub_estoque_id, qtd) values (v_peca, p_sub_destino, 1)
      on conflict (peca_id, sub_estoque_id) do update set qtd = campo_estoque_saldo.qtd + 1, updated_at = now();
    v_cod := coalesce(_equip_codigo(v_r.serial), _equip_codigo(v_r.mac));
    if v_cod is not null and coalesce((select serializado from campo_estoque where id = v_peca), false) then
      insert into campo_estoque_serial (peca_id, serial, mac, sub_estoque_id, status)
        values (v_peca, v_cod, _equip_codigo(v_r.mac), p_sub_destino, 'disponivel') on conflict (serial) do nothing;
    end if;
    insert into campo_estoque_mov (peca_id, tipo, qtd, sub_destino_id, os_id, motivo, custo_unitario)
      values (v_peca, 'ajuste', 1, p_sub_destino, v_r.os_id, '[+1] ' || v_mot, _custo_peca(v_peca));
  end if;
  update campo_os_equipamentos set recebido_em = now(), recebido_por = auth.uid(), recebido_sub_id = p_sub_destino, peca_id = coalesce(peca_id, v_peca) where id = p_id;
  return jsonb_build_object('ok', true, 'peca_id', v_peca, 'sub', p_sub_destino);
end;$function$;
revoke all on function public.equip_retirado_receber(bigint, bigint, bigint, text) from public, anon;
grant execute on function public.equip_retirado_receber(bigint, bigint, bigint, text) to authenticated, service_role;


-- ═════════════════════════════════════════════════════════════════════════════════════
-- EQUIPAMENTO DA OS, TRANSFERÊNCIA DE VÁRIOS ITENS E CONFERÊNCIA DO ESCRITÓRIO (30/12/2026)
-- As funções repetidas abaixo (finalizar_os_estoque e equip_retirado_receber) valem sobre as de cima.
-- ═════════════════════════════════════════════════════════════════════════════════════
-- de onde veio o aparelho instalado: estoque do técnico, já era do cliente, ou fora do estoque dele
alter table public.campo_os_equipamentos add column if not exists origem text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campo_os_equipamentos_origem_check') then
    alter table public.campo_os_equipamentos add constraint campo_os_equipamentos_origem_check check (origem is null or origem in ('estoque', 'cliente', 'fora'));
  end if;
end $$;

-- O que o sistema já sabe sobre os aparelhos desta OS, para o técnico não digitar: as ONUs autorizadas e
-- desautorizadas nela, a ONU que está no login, o MAC que conecta e o comodato do cliente. Só código de
-- aparelho: nada de senha, telefone ou endereço. Vale para a OS do próprio técnico ou para o escritório.
create or replace function public.campo_equip_da_os(p_os_id bigint)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_os record; v_login record;
begin
  perform public.exigir_equipe();
  select o.id, trim(coalesce(o.cliente_id, '')) as cliente_id, o.login_cliente into v_os from campo_os o
   where o.id = p_os_id
     and (coalesce(meu_perfil(), '') in ('admin', 'operador') or o.tecnico_id in (select t.id from campo_tecnicos t where t.user_id = auth.uid()));
  if not found then return null; end if;
  select l.ixc_id, l.mac into v_login from clientes_logins l
   where (nullif(trim(coalesce(v_os.login_cliente, '')), '') is not null and l.login = v_os.login_cliente)
      or (v_os.cliente_id ~ '^[0-9]+$' and l.cliente_id::text = v_os.cliente_id)
   order by (l.login is not distinct from v_os.login_cliente) desc, l.ativo desc nulls last, l.id desc limit 1;
  return jsonb_build_object(
    'onu', (select f.serial from ixc_fibras f where f.id_login = v_login.ixc_id and nullif(trim(coalesce(f.serial, '')), '') is not null
             order by nullif(regexp_replace(f.id, '\D', '', 'g'), '')::bigint desc nulls last limit 1),
    'roteador', _equip_codigo(v_login.mac),
    'operacoes', coalesce((select jsonb_agg(jsonb_build_object('tipo', a.tipo, 'serial', a.serial) order by a.id) from ixc_onu_autorizacoes a
                            where a.os_id = v_os.id and a.status = 'concluida' and not coalesce(a.simulacao, false) and nullif(trim(coalesce(a.serial, '')), '') is not null), '[]'::jsonb),
    'comodatos', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'peca_id', c.peca_id, 'nome', e.nome,
                              -- "codigo" é o do IXC (não está na etiqueta); "serial" é a de fábrica, quando se sabe
                              'serial', coalesce(s.serial_fabrica, case when c.ixc_patrimonio_id is null then c.serial end),
                              'codigo', case when c.ixc_patrimonio_id is not null then coalesce(s.serial, c.serial) end, 'mac', c.mac) order by c.data_entrega desc)
                            from campo_comodato c join campo_estoque e on e.id = c.peca_id
                            left join campo_estoque_serial s on s.comodato_id = c.id
                            where c.status = 'ativo' and c.cliente_id::text = v_os.cliente_id), '[]'::jsonb));
end $function$;
revoke all on function public.campo_equip_da_os(bigint) from public, anon;
grant execute on function public.campo_equip_da_os(bigint) to authenticated, service_role;

-- a finalização guarda a origem
create or replace function public.finalizar_os_estoque(p_os_id bigint, p_pecas jsonb default '[]'::jsonb, p_equip jsonb default '[]'::jsonb, p_chave text default null::text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_tec_id bigint; v_sub_id bigint; v_e jsonb; v_it record; v_saldo integer; v_nome text; v_chave text; v_cli text;
  v_mac text; v_sn text; v_mod text; v_peca bigint; v_acao text; v_com bigint; v_com_peca bigint;
  v_n_eq integer := 0; v_n_baixa integer := 0;
begin perform public.exigir_equipe();
  select id into v_tec_id from campo_tecnicos where user_id = auth.uid();
  if v_tec_id is null then raise exception 'Usuário não é um técnico.'; end if;
  -- trava a OS: dois toques seguidos no botão esperam um pelo outro
  select fin_chave, cliente_id into v_chave, v_cli from campo_os where id = p_os_id and tecnico_id = v_tec_id for update;
  if not found then raise exception 'OS não pertence a este técnico.'; end if;
  if p_chave is not null then
    if v_chave = p_chave then return jsonb_build_object('ja_registrado', true); end if;
  elsif exists (select 1 from campo_os_equipamentos where os_id = p_os_id)
     or exists (select 1 from campo_estoque_mov where os_id = p_os_id and tipo = 'consumo_os') then
    return jsonb_build_object('ja_registrado', true);
  end if;
  select id into v_sub_id from campo_sub_estoques
    where tipo = 'tecnico' and tecnico_id = v_tec_id and ativo = true limit 1;

  -- 1) equipamentos primeiro: o comodato automático pega o MAC/série deles
  for v_e in select * from jsonb_array_elements(coalesce(p_equip, '[]'::jsonb)) loop
    v_acao := case when v_e->>'acao' = 'retirado' then 'retirado' else 'instalado' end;
    v_mac := _equip_codigo(v_e->>'mac');
    v_sn := _equip_codigo(v_e->>'serial');
    v_mod := nullif(trim(coalesce(v_e->>'modelo','')),'');
    v_peca := nullif(v_e->>'peca_id','')::bigint;
    v_com := null;
    if v_acao = 'retirado' and coalesce(v_e->>'comodato_id','') ~ '^[0-9]+$' then
      select c.id, c.peca_id into v_com, v_com_peca from campo_comodato c
       where c.id = (v_e->>'comodato_id')::bigint and c.status = 'ativo' and c.cliente_id::text = trim(coalesce(v_cli,''));
      if v_com is not null then v_peca := v_com_peca; end if;
    end if;
    -- "0" no MAC, sem mais nada, não é equipamento
    if v_mac is null and v_sn is null and v_peca is null and v_mod is null then continue; end if;
    insert into campo_os_equipamentos (os_id, mac, serial, modelo, peca_id, tecnico_id, acao, comodato_id, origem)
      values (p_os_id, v_mac, v_sn, v_mod, v_peca, v_tec_id, v_acao, v_com,
              case when v_acao = 'instalado' and v_e->>'origem' in ('estoque', 'cliente', 'fora') then v_e->>'origem' end);
    v_n_eq := v_n_eq + 1;
  end loop;

  -- 2) baixa: peças avulsas + uma unidade por equipamento instalado ligado a uma peça
  for v_it in
    select peca_id, sum(qtd)::int qtd from (
      select nullif(x->>'peca_id','')::bigint peca_id, (x->>'qtd')::int qtd from jsonb_array_elements(coalesce(p_pecas,'[]'::jsonb)) x
      union all
      select nullif(x->>'peca_id','')::bigint, 1 from jsonb_array_elements(coalesce(p_equip,'[]'::jsonb)) x where coalesce(x->>'acao','') <> 'retirado'
    ) t where peca_id is not null and coalesce(qtd,0) > 0
    group by peca_id order by peca_id
  loop
    if v_sub_id is null then raise exception 'Você não tem estoque atribuído. Fale com o escritório.'; end if;
    select qtd into v_saldo from campo_estoque_saldo
      where peca_id = v_it.peca_id and sub_estoque_id = v_sub_id for update;
    select nome into v_nome from campo_estoque where id = v_it.peca_id;
    if v_saldo is null or v_saldo < v_it.qtd then
      raise exception 'Saldo insuficiente de % no seu estoque (tem %, usou %).', coalesce(v_nome,'peça'), coalesce(v_saldo,0), v_it.qtd;
    end if;
    update campo_estoque_saldo set qtd = qtd - v_it.qtd, updated_at = now()
      where peca_id = v_it.peca_id and sub_estoque_id = v_sub_id;
    insert into campo_estoque_mov (peca_id, tipo, qtd, sub_origem_id, os_id, tecnico_id, motivo, custo_unitario)
      values (v_it.peca_id, 'consumo_os', v_it.qtd, v_sub_id, p_os_id, v_tec_id, 'Consumo na OS #'||p_os_id, _custo_peca(v_it.peca_id));
    insert into campo_os_pecas (os_id, peca_id, peca_nome, qtd, sub_estoque_id)
      values (p_os_id, v_it.peca_id, v_nome, v_it.qtd, v_sub_id);
    v_n_baixa := v_n_baixa + v_it.qtd;
  end loop;
  if p_chave is not null then update campo_os set fin_chave = p_chave where id = p_os_id; end if;
  return jsonb_build_object('equipamentos', v_n_eq, 'baixas', v_n_baixa);
end;$function$;

-- cabos em metro (vieram do IXC como "RL" e "MC", mas a conta sempre foi em metros)
update public.campo_estoque set unidade = 'metro' where ixc_produto_id in ('180', '21', '34') and unidade in ('RL', 'MC');
update public.campo_estoque set nome = 'ROTEADOR MULTILASER AC FAST' where ixc_produto_id = '169' and nome = 'RROTEADOR MULTILASER AC FAST';

-- vários itens numa transferência só: ou vai tudo, ou não vai nada
create or replace function public.transferir_estoque_lote(p_sub_origem bigint, p_sub_destino bigint, p_itens jsonb, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_i jsonb; v_n integer := 0; v_un integer := 0; v_nome text; v_peca bigint; v_qtd integer;
begin
  perform public.exigir_escritorio();
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then raise exception 'Informe ao menos um item.'; end if;
  if jsonb_array_length(p_itens) > 100 then raise exception 'No máximo 100 itens por vez.'; end if;
  for v_i in select * from jsonb_array_elements(p_itens) loop
    v_peca := nullif(v_i->>'peca_id', '')::bigint; v_qtd := nullif(v_i->>'qtd', '')::int;
    begin
      perform transferir_estoque_v2(v_peca, p_sub_origem, p_sub_destino, v_qtd, p_motivo,
        case when jsonb_typeof(v_i->'seriais') = 'array' and jsonb_array_length(v_i->'seriais') > 0 then array(select jsonb_array_elements_text(v_i->'seriais')) end);
    exception when others then
      select nome into v_nome from campo_estoque where id = v_peca;
      raise exception '%: %', coalesce(v_nome, 'Item'), sqlerrm;
    end;
    v_n := v_n + 1; v_un := v_un + v_qtd;
  end loop;
  return jsonb_build_object('itens', v_n, 'unidades', v_un);
end $function$;
revoke all on function public.transferir_estoque_lote(bigint, bigint, jsonb, text) from public, anon;
grant execute on function public.transferir_estoque_lote(bigint, bigint, jsonb, text) to authenticated, service_role;

-- retirada: a unidade que volta guarda a série de fábrica que o sistema já sabia
create or replace function public.equip_retirado_receber(p_id bigint, p_sub_destino bigint, p_peca_id bigint default null, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_r record; v_peca bigint; v_mot text; v_cod text; v_num text; v_serie bigint;
begin
  perform public.exigir_escritorio();
  select e.*, o.numero into v_r from campo_os_equipamentos e join campo_os o on o.id = e.os_id where e.id = p_id for update of e;
  if not found then raise exception 'Equipamento não encontrado.'; end if;
  if v_r.acao <> 'retirado' then raise exception 'Este equipamento não foi retirado.'; end if;
  if v_r.recebido_em is not null then raise exception 'Este equipamento já entrou no estoque.'; end if;
  if not exists (select 1 from campo_sub_estoques where id = p_sub_destino and ativo is not false) then raise exception 'Escolha o local.'; end if;
  v_num := lpad(coalesce(v_r.numero, v_r.os_id)::text, 4, '0');
  v_mot := 'Retirada na OS #' || v_num || coalesce(' · ' || nullif(trim(left(coalesce(p_motivo,''), 200)), ''), '');
  if v_r.comodato_id is not null and exists (select 1 from campo_comodato where id = v_r.comodato_id and status = 'ativo') then
    v_peca := (select peca_id from campo_comodato where id = v_r.comodato_id);
    select id into v_serie from campo_estoque_serial where comodato_id = v_r.comodato_id order by id limit 1;
    perform devolver_comodato(v_r.comodato_id, p_sub_destino, v_mot);
    update campo_estoque_serial set serial_fabrica = coalesce(serial_fabrica, nullif(_equip_codigo(v_r.serial), upper(serial))), mac = coalesce(mac, _equip_codigo(v_r.mac)) where id = v_serie;
  else
    v_peca := coalesce(p_peca_id, v_r.peca_id);
    if v_peca is null or not exists (select 1 from campo_estoque where id = v_peca) then raise exception 'Escolha qual item do estoque é este aparelho.'; end if;
    insert into campo_estoque_saldo (peca_id, sub_estoque_id, qtd) values (v_peca, p_sub_destino, 1)
      on conflict (peca_id, sub_estoque_id) do update set qtd = campo_estoque_saldo.qtd + 1, updated_at = now();
    v_cod := coalesce(_equip_codigo(v_r.serial), _equip_codigo(v_r.mac));
    if v_cod is not null and coalesce((select serializado from campo_estoque where id = v_peca), false) then
      insert into campo_estoque_serial (peca_id, serial, mac, sub_estoque_id, status)
        values (v_peca, v_cod, _equip_codigo(v_r.mac), p_sub_destino, 'disponivel') on conflict (serial) do nothing;
    end if;
    insert into campo_estoque_mov (peca_id, tipo, qtd, sub_destino_id, os_id, motivo, custo_unitario)
      values (v_peca, 'ajuste', 1, p_sub_destino, v_r.os_id, '[+1] ' || v_mot, _custo_peca(v_peca));
  end if;
  update campo_os_equipamentos set recebido_em = now(), recebido_por = auth.uid(), recebido_sub_id = p_sub_destino, peca_id = coalesce(v_peca, peca_id) where id = p_id;
  return jsonb_build_object('ok', true, 'peca_id', v_peca, 'sub', p_sub_destino);
end;$function$;

-- instalado sem estar no estoque do técnico: o escritório diz qual item é e de onde saiu (vira comodato),
-- ou dispensa (não é da empresa / já foi acertado de outro jeito)
create or replace function public.equip_fora_resolver(p_id bigint, p_peca_id bigint default null, p_sub_origem bigint default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_r record; v_com bigint; v_num text;
begin
  perform public.exigir_escritorio();
  select e.*, o.numero, trim(coalesce(o.cliente_id, '')) as cli into v_r from campo_os_equipamentos e join campo_os o on o.id = e.os_id where e.id = p_id for update of e;
  if not found then raise exception 'Equipamento não encontrado.'; end if;
  if v_r.acao <> 'instalado' or v_r.origem is distinct from 'fora' then raise exception 'Este equipamento não precisa de acerto.'; end if;
  if v_r.recebido_em is not null then raise exception 'Este equipamento já foi acertado.'; end if;
  if p_peca_id is not null then
    if p_sub_origem is null then raise exception 'Escolha de qual estoque saiu.'; end if;
    v_num := lpad(coalesce(v_r.numero, v_r.os_id)::text, 4, '0');
    if v_r.cli ~ '^[0-9]+$' and exists (select 1 from clientes where id::text = v_r.cli) then
      v_com := adicionar_comodato_manual(v_r.cli::bigint, p_peca_id, p_sub_origem, 1, v_r.serial, v_r.mac, v_r.modelo, v_r.tecnico_id);
      update campo_comodato set os_id = v_r.os_id where id = v_com;
    else
      perform saida_estoque(p_peca_id, p_sub_origem, 1, 'uso_infra', 'Instalado na OS #' || v_num);
    end if;
  end if;
  update campo_os_equipamentos set recebido_em = now(), recebido_por = auth.uid(), recebido_sub_id = p_sub_origem, peca_id = coalesce(p_peca_id, peca_id), comodato_id = coalesce(v_com, comodato_id) where id = p_id;
  return jsonb_build_object('ok', true, 'comodato_id', v_com);
end;$function$;
revoke all on function public.equip_fora_resolver(bigint, bigint, bigint) from public, anon;
grant execute on function public.equip_fora_resolver(bigint, bigint, bigint) to authenticated, service_role;
