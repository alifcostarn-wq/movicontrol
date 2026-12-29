-- ============================================================================
-- TRANSFERÊNCIAS ENTRE BANCOS: IXC → MoviOne
-- ----------------------------------------------------------------------------
-- A transferência lançada no IXC (ModoBank → Itaú, Lytex → Itaú, depósito do
-- caixa...) aparece sozinha no MoviOne, com as duas pontas, do dia da virada em
-- diante (ixc_receber_inicio, em ixc-receber.sql). O servidor lê junto com o
-- contas a receber (api/_ixc_transferencias.js), de 15 em 15 minutos.
--
--  * ixc_transferencias: o espelho. Só números, dia e valor; o histórico, que
--    às vezes tem nome, fica no IXC;
--  * a equipe digitou a mesma transferência nos dois? O MoviOne reconhece (mesmas
--    contas, mesmo valor, mesmo dia ou o vizinho) e fica só com a dela;
--  * corrigida ou apagada no IXC: aqui também, na leitura seguinte;
--  * entre duas contas do IXC que são o mesmo banco no MoviOne (os dois caixas em
--    dinheiro): não muda nada aqui;
--  * dia com o caixa fechado não muda: fica em receber_pendencias, à vista.
--
-- Só aditivo. Roda depois de ixc-receber.sql e ixc-pagar-envio.sql.
-- ============================================================================
create table if not exists public.ixc_transferencias (
  id bigint primary key,                          -- fn_tranferencia_caixa.id do IXC
  dia date not null,
  valor numeric(14,2) not null,
  de_razao bigint not null,                       -- conta do razão de onde saiu (contas.id_planejamento)
  para_razao bigint not null,                     -- e a que recebeu
  removido boolean not null default false,        -- não existe mais no IXC
  criado_em timestamptz not null default now(),
  mudou_em timestamptz not null default now()
);
create index if not exists ixc_transferencias_dia_idx on public.ixc_transferencias (dia);
comment on table public.ixc_transferencias is 'Espelho das transferências entre contas do IXC, só leitura. Gravado por api/_ixc_transferencias.js.';
alter table public.ixc_transferencias enable row level security;
revoke all on public.ixc_transferencias from anon, authenticated;

alter table public.mov_bancarias
  add column if not exists origem text,           -- nulo = feita no MoviOne; 'ixc' = veio do IXC
  add column if not exists origem_chave text;     -- x|<número da transferência>|s (saída) ou |e (entrada)
create unique index if not exists mov_bancarias_origem_uq on public.mov_bancarias (origem_chave) where origem = 'ixc' and deletado is not true;

-- conta do razão do IXC → banco do MoviOne (o mesmo de-para dos recebimentos)
create or replace function public.ixc_transferencias_banco(p_razao bigint)
returns bigint language sql stable security definer set search_path = public as $$
  select k.banco_id from ixc_contas_bancarias cb join ixc_receber_bancos k on k.ixc_contas_id = cb.id where cb.id_planejamento = p_razao order by cb.id limit 1
$$;
revoke all on function public.ixc_transferencias_banco(bigint) from public, anon, authenticated;

/* Grava uma leitura. `p`:
     transferencias  [{ id, dia, valor, de, para }], as mais novas do IXC
     desde_id        o número da mais antiga lida (nulo: a leitura veio inteira)
     removidas       procuradas uma a uma no IXC e não achadas
   Volta em "faltam" as que deviam ter vindo e não vieram: o servidor procura cada
   uma no IXC antes de dizer que foi apagada. */
create or replace function public.ixc_transferencias_gravar(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_novas int; v_mudadas int; v_sairam int; v_faltam jsonb;
begin
  if not public.ixc_receber_do_servidor() then raise exception 'Só o servidor grava a leitura do IXC' using errcode = '42501'; end if;
  with lidas as (
    select distinct on (x.id) x.* from jsonb_to_recordset(coalesce(p->'transferencias', '[]'::jsonb)) x(id bigint, dia date, valor numeric, de bigint, para bigint)
     where x.id > 0 and x.dia is not null and x.valor > 0 and x.de > 0 and x.para > 0 and x.de <> x.para order by x.id
  ), g as (
    insert into ixc_transferencias as t (id, dia, valor, de_razao, para_razao) select id, dia, round(valor, 2), de, para from lidas
    on conflict (id) do update set dia = excluded.dia, valor = excluded.valor, de_razao = excluded.de_razao, para_razao = excluded.para_razao, removido = false, mudou_em = now()
      where (t.dia, t.valor, t.de_razao, t.para_razao, t.removido) is distinct from (excluded.dia, excluded.valor, excluded.de_razao, excluded.para_razao, false)
    returning (xmax = 0) as nova
  ) select count(*) filter (where nova), count(*) filter (where not nova) into v_novas, v_mudadas from g;
  update ixc_transferencias set removido = true, mudou_em = now()
   where not removido and id in (select z::bigint from jsonb_array_elements_text(coalesce(p->'removidas', '[]'::jsonb)) z);
  get diagnostics v_sairam = row_count;
  if p ? 'transferencias' then
    select jsonb_agg(z.id) into v_faltam from (
      select t.id from ixc_transferencias t
       where not t.removido and t.dia >= ixc_receber_inicio() and (nullif(p->>'desde_id', '') is null or t.id > (p->>'desde_id')::bigint)
         and not exists (select 1 from jsonb_array_elements(p->'transferencias') x where (x->>'id')::bigint = t.id)
       order by t.id desc limit 10) z;
  end if;
  return jsonb_build_object('novas', v_novas, 'mudadas', v_mudadas, 'apagadas', v_sairam, 'faltam', coalesce(v_faltam, '[]'::jsonb));
end $$;
revoke all on function public.ixc_transferencias_gravar(jsonb) from public, anon, authenticated;
grant execute on function public.ixc_transferencias_gravar(jsonb) to service_role;

/* Deixa as movimentações bancárias iguais ao espelho, do dia da virada em diante.
   Só mexe no que mudou. */
create or replace function public.ixc_transferencias_lancar()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_modo text; v_de date := ixc_receber_inicio(); r record; s record; v_trava date; v_quer boolean; v_dele text; v_pend jsonb := '[]'::jsonb;
  v_novas int := 0; v_mudadas int := 0; v_sairam int := 0; v_iguais int := 0; v_res jsonb;
begin
  if not public.ixc_receber_do_servidor() then raise exception 'Só o servidor lança as transferências do IXC' using errcode = '42501'; end if;
  select c.receber_modo into v_modo from ixc_sync_config c where c.id = 1 for update;
  if v_modo is distinct from 'ativo' then return jsonb_build_object('pulado', coalesce(v_modo, 'sem configuração')); end if;
  perform set_config('ixc.receber', 'on', true);
  for r in
    select t.id, t.dia, t.valor, t.removido, t.de_razao, t.para_razao, 'x|' || t.id as chave, a.id as de_id, a.nome as de_nome, b.id as para_id, b.nome as para_nome
      from ixc_transferencias t
      left join bancos a on a.id = ixc_transferencias_banco(t.de_razao)
      left join bancos b on b.id = ixc_transferencias_banco(t.para_razao)
     where t.dia >= v_de or exists (select 1 from mov_bancarias m where m.origem = 'ixc' and m.deletado is not true and m.origem_chave = 'x|' || t.id || '|s')
     order by t.dia, t.id
  loop
    -- uma das pontas é conta do IXC que não tem banco aqui: não entra pela metade
    if not r.removido and r.dia >= v_de and (r.de_id is null) <> (r.para_id is null) then
      v_pend := v_pend || jsonb_build_object('motivo', 'transf_sem_banco', 'dia', r.dia, 'valor', r.valor, 'numero', r.id, 'de', r.de_nome, 'para', r.para_nome,
        'conta_ixc', (select min(cb.id) from ixc_contas_bancarias cb where cb.id_planejamento = case when r.de_id is null then r.de_razao else r.para_razao end));
    end if;
    v_quer := not r.removido and r.dia >= v_de and r.de_id is not null and r.para_id is not null and r.de_id <> r.para_id;
    select m.id as saida, m.pair_id, m.data, m.conta_id as de_conta, m.valor, e.id as entrada, e.conta_id as para_conta, e.valor as entrou into s
      from mov_bancarias m left join mov_bancarias e on e.origem = 'ixc' and e.deletado is not true and e.origem_chave = r.chave || '|e'
     where m.origem = 'ixc' and m.deletado is not true and m.origem_chave = r.chave || '|s';
    if s.saida is not null and s.entrada is null then                                                  -- par pela metade (não deveria existir): refaz
      update mov_bancarias set deletado = true, deletado_em = now(), deletado_por = 'IXC' where id = s.saida; s.saida := null;
    end if;
    -- a mesma, digitada pela equipe: vale a dela
    v_dele := null;
    if v_quer and (s.saida is null or s.pair_id = 'ixc_' || r.id) then
      select m.pair_id into v_dele from mov_bancarias m join mov_bancarias e on e.pair_id = m.pair_id and e.cat = 'transferencia_entrada' and e.origem is null and e.deletado is not true
       where m.cat = 'transferencia_saida' and m.origem is null and m.deletado is not true and m.conta_id = r.de_id and e.conta_id = r.para_id
         and m.valor = -r.valor and e.valor = r.valor and abs(m.data - r.dia) <= 1
         -- a do dia vizinho pode ser outra igual, que também está no IXC (ex.: a de 28/12, digitada antes da virada)
         and (m.data = r.dia or not exists (select 1 from ixc_transferencias o where o.id <> r.id and not o.removido and o.dia = m.data
               and o.valor = r.valor and o.de_razao = r.de_razao and o.para_razao = r.para_razao))
       order by abs(m.data - r.dia), m.id limit 1;
    end if;
    if (v_quer and v_dele is null and s.saida is not null and s.entrada is not null and s.data = r.dia and s.de_conta = r.de_id and s.para_conta = r.para_id and s.valor = -r.valor and s.entrou = r.valor)
       or (not v_quer and s.saida is null) then continue; end if;
    -- caixa daquele dia já fechado, no antes ou no depois: não mexe, avisa
    select max(caixa_trava_ate(z.conta)) into v_trava from (values (r.de_id, r.dia), (r.para_id, r.dia), (s.de_conta, s.data), (s.para_conta, s.data)) z(conta, dia)
     where z.conta is not null and z.dia is not null and z.dia <= caixa_trava_ate(z.conta);
    if v_trava is not null then
      v_pend := v_pend || jsonb_build_object('motivo', 'transf_caixa_fechado', 'dia', r.dia, 'valor', r.valor, 'numero', r.id, 'de', r.de_nome, 'para', r.para_nome, 'fechado_ate', v_trava);
      continue;
    end if;
    begin
      if not v_quer then
        update mov_bancarias set deletado = true, deletado_em = now(), deletado_por = 'IXC' where origem = 'ixc' and deletado is not true and origem_chave in (r.chave || '|s', r.chave || '|e');
        insert into auditoria (usuario_nome, acao, modulo, registro_tabela, registro_id, detalhe)
        values ('IXC', 'cancelamento', 'Transferências', 'mov_bancarias', s.pair_id, 'Transferência ' || r.id || ' do IXC, de ' || ixc_pagar_rs(abs(s.valor)) || case when r.removido then ': apagada no IXC' else ': mudou no IXC e não vale mais aqui' end);
        v_sairam := v_sairam + 1;
      elsif v_dele is not null then
        if s.saida is not null then                                                                    -- já tinha entrado sozinha: fica uma só
          update mov_bancarias set deletado = true, deletado_em = now(), deletado_por = 'IXC' where origem = 'ixc' and deletado is not true and origem_chave in (r.chave || '|s', r.chave || '|e');
        end if;
        update mov_bancarias set origem = 'ixc', origem_chave = r.chave || case cat when 'transferencia_saida' then '|s' else '|e' end, data = r.dia
         where pair_id = v_dele and deletado is not true and cat in ('transferencia_saida', 'transferencia_entrada');
        v_iguais := v_iguais + 1;
      elsif s.saida is null then
        insert into mov_bancarias (conta_id, conta_nome, data, cat, descricao, valor, pair_id, ts, conta_dest_nome, conta_orig_nome, usuario_nome, origem, origem_chave) values
          (r.de_id, r.de_nome, r.dia, 'transferencia_saida', 'Transferência do IXC', -r.valor, 'ixc_' || r.id, (extract(epoch from clock_timestamp()) * 1000)::bigint, r.para_nome, null, null, 'ixc', r.chave || '|s'),
          (r.para_id, r.para_nome, r.dia, 'transferencia_entrada', 'Transferência do IXC', r.valor, 'ixc_' || r.id, (extract(epoch from clock_timestamp()) * 1000)::bigint, null, r.de_nome, null, 'ixc', r.chave || '|e');
        v_novas := v_novas + 1;
      else
        update mov_bancarias set data = r.dia, conta_id = r.de_id, conta_nome = r.de_nome, valor = -r.valor, conta_dest_nome = r.para_nome where id = s.saida;
        update mov_bancarias set data = r.dia, conta_id = r.para_id, conta_nome = r.para_nome, valor = r.valor, conta_orig_nome = r.de_nome where id = s.entrada;
        insert into auditoria (usuario_nome, acao, modulo, registro_tabela, registro_id, detalhe)
        values ('IXC', 'alteracao', 'Transferências', 'mov_bancarias', s.pair_id, 'Transferência ' || r.id || ' corrigida no IXC: ' || r.de_nome || ' → ' || r.para_nome || ', de ' || ixc_pagar_rs(abs(s.valor)) || ' (' || to_char(s.data, 'DD/MM') || ') para ' || ixc_pagar_rs(r.valor) || ' (' || to_char(r.dia, 'DD/MM') || ')');
        v_mudadas := v_mudadas + 1;
      end if;
    exception when others then
      -- uma recusada não derruba as outras
      v_pend := v_pend || jsonb_build_object('motivo', 'transf_recusada', 'dia', r.dia, 'valor', r.valor, 'numero', r.id, 'de', r.de_nome, 'para', r.para_nome, 'erro', left(sqlerrm, 160));
    end;
  end loop;
  -- digitada aqui há mais de 2 horas e que não está no IXC: pode ser esquecimento lá, ou valor diferente nos dois
  v_pend := v_pend || coalesce((
    select jsonb_agg(jsonb_build_object('motivo', 'transf_so_aqui', 'dia', m.data, 'valor', -m.valor, 'de', m.conta_nome, 'para', m.conta_dest_nome) order by m.data, m.id)
      from mov_bancarias m where m.cat = 'transferencia_saida' and m.origem is null and m.deletado is not true and m.data >= v_de and m.created_at < now() - interval '2 hours'
       and m.conta_id in (select banco_id from ixc_receber_bancos)), '[]'::jsonb);
  select jsonb_build_object('novas', v_novas, 'reconhecidas', v_iguais, 'mudadas', v_mudadas, 'sairam', v_sairam, 'pendencias', jsonb_array_length(v_pend),
      'ixc', coalesce((select sum(t.valor) from ixc_transferencias t where not t.removido and t.dia >= v_de
                        and ixc_transferencias_banco(t.de_razao) <> ixc_transferencias_banco(t.para_razao)), 0),
      'movione', coalesce((select sum(m.valor) from mov_bancarias m where m.origem = 'ixc' and m.deletado is not true and m.cat = 'transferencia_entrada'), 0)) into v_res;
  update ixc_sync_config set receber_pendencias = nullif(coalesce(receber_pendencias, '[]'::jsonb) || v_pend, '[]'::jsonb) where id = 1 and jsonb_array_length(v_pend) > 0;
  perform set_config('ixc.receber', '', true);
  return v_res;
end $$;
revoke all on function public.ixc_transferencias_lancar() from public, anon, authenticated;
grant execute on function public.ixc_transferencias_lancar() to service_role;

-- ---------- a transferência do IXC só muda pela leitura ----------
create or replace function public.ixc_transferencias_protege()
returns trigger language plpgsql security definer set search_path = public as $$
declare v mov_bancarias%rowtype;
begin
  if coalesce(current_setting('ixc.receber', true), '') = 'on' then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then new.origem := null; new.origem_chave := null; return new; end if;           -- ninguém mais marca como vinda do IXC
  if old.origem is distinct from 'ixc' then
    if tg_op = 'UPDATE' then new.origem := old.origem; new.origem_chave := old.origem_chave; end if;
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then return null; end if;                                                         -- ignora: a tela pode estar com a lista velha
  v := old;                                                                                             -- idem: fica como estava, menos a conferência do extrato
  v.conciliado := new.conciliado; v.conciliado_em := new.conciliado_em; v.conciliado_fitid := new.conciliado_fitid;
  return v;
end $$;
create or replace trigger a_ixc_transf_protege before insert or update or delete on public.mov_bancarias
  for each row execute function public.ixc_transferencias_protege();                                    -- "a_": antes da trava do caixa
