-- ACL esperado após o ajuste operacional de produção.
revoke all privileges on public.medico_cirurgias from public, anon, authenticated, service_role;
do $$
declare colunas text;
begin
  select string_agg(quote_ident(attname), ', ') into colunas
    from pg_attribute where attrelid='public.medico_cirurgias'::regclass and attnum>0 and not attisdropped;
  execute format('revoke all privileges (%s) on public.medico_cirurgias from public, anon, authenticated, service_role', colunas);
end;
$$;
grant select on public.medico_cirurgias to authenticated;
grant select, insert, update, delete on public.medico_cirurgias to service_role;
do $$
begin
  if not (select relrowsecurity from pg_class where oid='public.medico_cirurgias'::regclass)
    or exists (select 1 from unnest(array['anon','authenticated','service_role']) as r(papel)
      cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES','MAINTAIN']) as p(privilegio)
      where has_table_privilege(papel,'public.medico_cirurgias',privilegio) <>
        (case papel when 'authenticated' then privilegio='SELECT'
          when 'service_role' then privilegio in ('SELECT','INSERT','UPDATE','DELETE') else false end))
    or exists (select 1 from unnest(array['anon','authenticated','service_role']) as r(papel)
      cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) as p(privilegio)
      where has_any_column_privilege(papel,'public.medico_cirurgias',privilegio) <>
        (case papel when 'authenticated' then privilegio='SELECT'
          when 'service_role' then privilegio in ('SELECT','INSERT','UPDATE') else false end))
  then raise exception 'ACL efetiva de medico_cirurgias divergente. Revise concessoes herdadas antes de prosseguir.'; end if;
end;
$$;

alter table public.medico_movimentos
  add column manual_estornado_em timestamptz,
  add column manual_motivo_estorno text,
  add column manual_substitui uuid references public.medico_movimentos(id) on delete set null,
  add column manual_confirmado_por uuid references public.medico_movimentos(id) on delete set null,
  add column manual_distinto_confirmado boolean not null default false;

alter table public.medico_extratos_importados
  add column versao bigint, add column versao_cobertura bigint;
with ordenados as (
  select id, row_number() over (partition by user_id order by criado_em, id) as versao
  from public.medico_extratos_importados
)
update public.medico_extratos_importados e set versao = o.versao from ordenados o where e.id = o.id;
alter table public.medico_extratos_importados alter column versao set not null;
create unique index medico_extratos_user_versao_idx on public.medico_extratos_importados(user_id, versao desc);

create function medico_interno.versionar_extrato_medico()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  select coalesce(max(versao),0) + 1 into new.versao from public.medico_extratos_importados where user_id = new.user_id;
  new.versao_cobertura := null;
  new.cobertura_confirmada_em := null;
  new.criado_em := clock_timestamp();
  return new;
end;
$$;
revoke execute on function medico_interno.versionar_extrato_medico() from public, anon, authenticated, service_role;
create trigger medico_versionar_extrato before insert on public.medico_extratos_importados
for each row execute function medico_interno.versionar_extrato_medico();

create function public.confirmar_cobertura_bancaria_medica(p_user_id uuid, p_importacao uuid, p_inicio date, p_fim date, p_periodo_conferido boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_ultimo public.medico_extratos_importados%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_ultimo from public.medico_extratos_importados where user_id = p_user_id order by versao desc limit 1;
  if not found or v_ultimo.id is distinct from p_importacao or p_inicio is null or p_fim is null or p_periodo_conferido is distinct from true
    or p_inicio > coalesce(v_ultimo.primeiro_dia, v_ultimo.ultimo_dia)
    or p_fim < v_ultimo.ultimo_dia or p_fim > (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    or exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
      and status in ('preparando','backup_concluido','limpando_arquivos')) then return false; end if;
  update public.medico_extratos_importados set cobertura_inicio=p_inicio, cobertura_fim=p_fim,
    cobertura_confirmada_em=clock_timestamp(), versao_cobertura=versao
    where id=v_ultimo.id and user_id=p_user_id;
  return true;
end;
$$;
revoke execute on function public.confirmar_cobertura_bancaria_medica(uuid, uuid, date, date, boolean) from public, anon, authenticated;
grant execute on function public.confirmar_cobertura_bancaria_medica(uuid, uuid, date, date, boolean) to service_role;

create function public.relogio_financeiro_medico()
returns timestamptz language sql stable security invoker set search_path = '' as $$ select statement_timestamp() $$;
revoke execute on function public.relogio_financeiro_medico() from public, anon, authenticated;
grant execute on function public.relogio_financeiro_medico() to service_role;

create or replace function public.gerenciar_agenda_medica(p_user_id uuid, p_id uuid, p_acao text, p_campos jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_atual public.medico_cirurgias%rowtype;
  v_nova public.medico_cirurgias%rowtype;
  v_agora timestamptz := statement_timestamp();
  v_hoje date := (v_agora at time zone 'America/Sao_Paulo')::date;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into v_atual from public.medico_cirurgias
    where id = p_id and user_id = p_user_id for update;
  if not found then raise exception 'cirurgia_inexistente' using errcode = 'P0001'; end if;
  if p_campos->>'revisao_agenda' is not null
    and (p_campos->>'revisao_agenda')::integer <> jsonb_array_length(v_atual.historico_agenda) then
    raise exception 'cirurgia_atualizada' using errcode = 'P0001';
  end if;
  if p_acao = 'confirmar' then
    if v_atual.cancelada_em is not null or v_atual.data > v_hoje then
      raise exception 'confirmacao_indisponivel' using errcode = 'P0001';
    end if;
    if not v_atual.confirmar then return; end if;
  elsif p_acao in ('cancelar', 'editar', 'excluir', 'reativar', 'desfazer_confirmacao') then
    if v_atual.demonstrativo_id is not null or v_atual.cobrada_em is not null
      or jsonb_array_length(v_atual.cobrancas) > 0 or v_atual.origem <> 'manual'
      or exists (
        select 1 from public.medico_demonstrativos d
        where d.user_id = p_user_id and d.itens @> jsonb_build_array(jsonb_build_object('cirurgia_id', p_id))
      ) then
      raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
    end if;
    if p_acao = 'desfazer_confirmacao' then
      if v_atual.confirmar or v_atual.cancelada_em is not null
        or (v_atual.historico_agenda -> -1 ->> 'acao') is distinct from 'confirmar' then
        raise exception 'confirmacao_indisponivel' using errcode = 'P0001';
      end if;
      if exists (select 1 from public.medico_outbox o where o.user_id = p_user_id
        and o.hospital_id = v_atual.hospital_id and o.referencia = to_char(v_atual.data, 'YYYY-MM')
        and o.acao = 'cobranca_demonstrativo' and o.destinatario is not null
        and o.status in ('processando', 'enviado', 'revisao')) then
        raise exception 'cirurgia_com_vinculos' using errcode = 'P0001';
      end if;
    elsif not v_atual.confirmar then
      raise exception 'cirurgia_ja_realizada' using errcode = 'P0001';
    elsif p_acao = 'reativar' and v_atual.cancelada_em is null then
      raise exception 'cirurgia_nao_cancelada' using errcode = 'P0001';
    end if;
    if p_acao = 'excluir' then
      perform set_config('medico.agenda_operacao', p_id::text, true);
      delete from public.medico_cirurgias where id = p_id and user_id = p_user_id;
      perform set_config('medico.agenda_operacao', '', true);
      return;
    end if;
    if p_acao = 'cancelar' and v_atual.cancelada_em is not null then return; end if;
  else
    raise exception 'acao_invalida' using errcode = '22023';
  end if;

  v_nova := v_atual;
  if p_acao = 'editar' then
    v_nova := jsonb_populate_record(v_atual, p_campos);
    if (v_atual.cancelada_em is not null or v_nova.data is distinct from v_atual.data)
      and v_nova.data < v_hoje then
      raise exception 'remarcacao_no_passado' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.medico_hospitais
      where id = v_nova.hospital_id and user_id = p_user_id) then
      raise exception 'hospital_invalido' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.candidatas_cirurgia_medica(
      p_user_id, v_nova.hospital_id, to_jsonb(v_nova)) c where c.id <> p_id) then
      raise exception 'cirurgia_duplicada' using errcode = 'P0001';
    end if;
  end if;

  perform set_config('medico.agenda_operacao', p_id::text, true);
  update public.medico_cirurgias set
    data = v_nova.data, hora = v_nova.hora, hospital_id = v_nova.hospital_id,
    paciente = v_nova.paciente, procedimento = v_nova.procedimento,
    convenio = v_nova.convenio, funcao = v_nova.funcao, valor = v_nova.valor,
    registro = v_nova.registro, atendimento = v_nova.atendimento, carteirinha = v_nova.carteirinha,
    senha = v_nova.senha, tuss = v_nova.tuss, observacao = v_nova.observacao,
    confirmar = p_acao <> 'confirmar',
    cancelada_em = case when p_acao = 'cancelar' then v_agora end,
    historico_agenda = historico_agenda || jsonb_build_array(jsonb_build_object(
      'acao', p_acao, 'em', v_agora, 'data_anterior', v_atual.data, 'hora_anterior', v_atual.hora,
      'hospital_anterior', v_atual.hospital_id, 'cancelada_em_anterior', v_atual.cancelada_em,
      'data', v_nova.data, 'hora', v_nova.hora, 'hospital_id', v_nova.hospital_id))
  where id = p_id and user_id = p_user_id;
  perform set_config('medico.agenda_operacao', '', true);
end;
$$;

create or replace function public.saldo_cobravel_medico(p_user_id uuid, p_nota uuid)
returns numeric language sql stable security invoker set search_path = '' as $$
  select coalesce(d.nota_liquido,d.valor_total) - d.recebido_alocado - coalesce(d.valor_pago,0)
  from public.medico_demonstrativos d join public.medico_hospitais h on h.id = d.hospital_id and h.user_id = d.user_id
  where d.id = p_nota and d.user_id = p_user_id and d.tipo = 'hospital'
    and h.cobrar_auto and not d.exemplo and not h.exemplo and not d.contestacao_aberta
    and d.nota_enviada_em is not null and (d.pago_em is null or d.valor_pago is not null)
    and coalesce(d.vencimento_em,d.nota_enviada_em + h.prazo_pagamento_dias) + h.cobrar_tolerancia <= (now() at time zone 'America/Sao_Paulo')::date
    and coalesce(d.nota_liquido,d.valor_total) > d.recebido_alocado + coalesce(d.valor_pago,0)
    and exists (
      select 1 from public.medico_extratos_importados e
      where e.user_id = d.user_id and e.versao_cobertura = e.versao and e.cobertura_inicio <= d.nota_enviada_em
        and e.cobertura_fim >= (now() at time zone 'America/Sao_Paulo')::date - 1
        and e.cobertura_confirmada_em between now() - interval '24 hours' and now()
        and not exists (select 1 from public.medico_extratos_importados recente
          where recente.user_id = e.user_id and recente.versao > e.versao)
        and not exists (
          select 1 from public.medico_alocacoes a join public.medico_movimentos m on m.id = a.movimento_id and m.user_id = a.user_id
          where a.user_id = d.user_id and a.demonstrativo_id = d.id
            and m.manual_estornado_em > e.cobertura_confirmada_em
        )
    )
    and not exists (
      select 1 from public.medico_movimentos m
      where m.user_id = d.user_id and m.sentido = 'entrada' and m.demonstrativo_id is null and m.manual_estornado_em is null
        and m.data >= d.nota_enviada_em::timestamp at time zone 'America/Sao_Paulo'
        and m.valor > coalesce((select sum(a.valor) from public.medico_alocacoes a
          where a.movimento_id = m.id and a.estornado_em is null),0)
    )
    and not exists (
      select 1 from public.medico_entradas e
      where e.user_id = d.user_id and e.canal = 'email' and e.tratado_em is null
        and e.recebido_em >= d.nota_enviada_em::timestamp at time zone 'America/Sao_Paulo'
        and (e.remetente_verificado in (lower(trim(h.email)),h.email_notas,h.email_cobrancas,h.email_financeiro)
          or e.remetente_verificado = any(h.emails_demonstrativos))
    );
$$;

drop function public.importar_extrato_medico(uuid,text,text,jsonb);
create function public.importar_extrato_medico(
  p_user_id uuid, p_hash text, p_origem text, p_linhas jsonb, p_conferencia jsonb default '[]'::jsonb
) returns integer language plpgsql security invoker set search_path = '' as $$
declare
  importacao uuid;
  v_novos integer;
  v_colisoes jsonb;
  v_escolha record;
  v_alocacao public.medico_alocacoes%rowtype;
  v_banco uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then
    raise exception 'reinicializacao_em_andamento' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_linhas) as l(data date) where l.data > (clock_timestamp() at time zone 'America/Sao_Paulo')::date) then
    raise exception 'extrato_data_futura' using errcode = 'P0001';
  end if;
  insert into public.medico_extratos_importados(user_id, arquivo_hash, origem, primeiro_dia, ultimo_dia, total)
    select p_user_id, p_hash, p_origem, min(l.data), max(l.data), count(*)
      from jsonb_to_recordset(p_linhas) as l(data date)
      having count(*) > 0 and max(l.data) <= (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    on conflict (user_id, arquivo_hash) do nothing returning id into importacao;
  if importacao is null then return 0; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric)
    join public.medico_movimentos m on m.user_id = p_user_id and m.origem = 'arquivo' and m.transacao_id = l.chave
    where m.valor <> abs(l.valor) or (m.data at time zone 'America/Sao_Paulo')::date <> l.data
      or (m.sentido = 'entrada') is distinct from (l.valor > 0)
  ) then raise exception 'identificador_bancario_divergente' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.chave), '[]'::jsonb) into v_colisoes from (
    select l.chave, l.data, l.valor, l.descricao,
      jsonb_agg(jsonb_build_object('id',m.id,'observacao',m.descricao,'nota',d.nota_numero,'hospital',h.nome) order by m.id) candidatos
    from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    join public.medico_movimentos m on m.user_id=p_user_id and m.origem='manual_pagamento'
      and m.manual_estornado_em is null and l.valor>0 and m.valor=l.valor
      and (m.data at time zone 'America/Sao_Paulo')::date=l.data
    join public.medico_alocacoes a on a.movimento_id=m.id and a.user_id=p_user_id and a.estornado_em is null
    join public.medico_demonstrativos d on d.id=a.demonstrativo_id and d.user_id=p_user_id
    join public.medico_hospitais h on h.id=d.hospital_id and h.user_id=p_user_id
    where not exists (select 1 from public.medico_movimentos x
      where x.user_id=p_user_id and x.origem='arquivo' and x.transacao_id=l.chave and x.sentido='entrada')
    group by l.chave,l.data,l.valor,l.descricao
  ) c;
  if jsonb_typeof(p_conferencia) is distinct from 'array'
    or jsonb_array_length(p_conferencia) <> jsonb_array_length(v_colisoes)
    or (select count(distinct r.chave) from jsonb_to_recordset(p_conferencia) as r(chave text)) <> jsonb_array_length(v_colisoes)
    or exists (
      select 1 from jsonb_to_recordset(p_conferencia) as r(chave text, pagamento_id uuid, distinto boolean, candidatos uuid[])
      where not exists (select 1 from jsonb_array_elements(v_colisoes) c where c->>'chave'=r.chave
        and (select array_agg((x->>'id')::uuid order by (x->>'id')::uuid) from jsonb_array_elements(c->'candidatos') x)
          = (select array_agg(x order by x) from unnest(r.candidatos) x)
        and ((r.distinto is true and r.pagamento_id is null)
          or (r.distinto is false and c->'candidatos' @> jsonb_build_array(jsonb_build_object('id',r.pagamento_id)))))
    )
    or exists (select 1 from jsonb_to_recordset(p_conferencia) as r(pagamento_id uuid)
      where r.pagamento_id is not null group by r.pagamento_id having count(*) > 1)
  then raise exception 'possivel_duplicidade_pagamento_manual' using errcode = 'P0001', detail = v_colisoes::text; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    join public.medico_movimentos m on m.user_id = p_user_id and m.transacao_id <> l.chave
      and m.valor = abs(l.valor) and m.sentido = case when l.valor > 0 then 'entrada' else 'saida' end
      and (m.data at time zone 'America/Sao_Paulo')::date = l.data
      and lower(trim(m.descricao)) = lower(trim(l.descricao))
      and m.origem <> 'manual_pagamento' and m.formato_extrato is distinct from p_origem
  ) then raise exception 'possivel_duplicidade_entre_fontes' using errcode = 'P0001'; end if;
  insert into public.medico_movimentos(user_id, origem, transacao_id, data, sentido, valor, descricao, formato_extrato)
    select p_user_id, 'arquivo', l.chave, l.data::timestamp at time zone 'America/Sao_Paulo',
      case when l.valor > 0 then 'entrada' else 'saida' end, abs(l.valor), l.descricao, p_origem
    from jsonb_to_recordset(p_linhas) as l(chave text, data date, valor numeric, descricao text)
    on conflict (user_id, origem, transacao_id, sentido) do nothing;
  get diagnostics v_novos = row_count;
  for v_escolha in select * from jsonb_to_recordset(p_conferencia) as r(chave text, pagamento_id uuid)
    where pagamento_id is not null order by chave loop
    select * into strict v_alocacao from public.medico_alocacoes
      where user_id=p_user_id and movimento_id=v_escolha.pagamento_id and estornado_em is null;
    select id into strict v_banco from public.medico_movimentos where user_id=p_user_id and origem='arquivo'
      and transacao_id=v_escolha.chave and sentido='entrada';
    perform set_config('medico.pagamento_manual',v_escolha.pagamento_id::text,true);
    if not public.conciliar_movimento_medico(p_user_id,v_escolha.pagamento_id,'[]'::jsonb,v_alocacao.id) then
      raise exception 'movimento_indisponivel' using errcode = 'P0001';
    end if;
    perform set_config('medico.pagamento_manual','',true);
    perform public.conciliar_movimento_medico(p_user_id,v_banco,jsonb_build_array(
      jsonb_build_object('demonstrativo_id',v_alocacao.demonstrativo_id,'valor',v_alocacao.valor)));
    update public.medico_movimentos set manual_confirmado_por=v_banco, manual_estornado_em=clock_timestamp(),
      manual_motivo_estorno='Confirmado em extrato'
      where user_id=p_user_id and id=v_escolha.pagamento_id;
  end loop;
  update public.medico_extratos_importados set novos = v_novos where id = importacao;
  return v_novos;
end;$$;

create or replace function public.conciliar_movimento_medico(
  p_user_id uuid, p_movimento_id uuid, p_partes jsonb, p_estorno uuid default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  movimento public.medico_movimentos%rowtype;
  nota public.medico_demonstrativos%rowtype;
  parte record;
  usado numeric;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select * into movimento from public.medico_movimentos
    where id = p_movimento_id and user_id = p_user_id and sentido = 'entrada' for update;
  if not found or movimento.demonstrativo_id is not null or movimento.manual_estornado_em is not null
    or (movimento.origem = 'manual_pagamento' and current_setting('medico.pagamento_manual', true) is distinct from movimento.id::text) then
    raise exception 'movimento_indisponivel' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then
    raise exception 'reinicializacao_em_andamento' using errcode = 'P0001';
  end if;

  if p_estorno is not null then
    update public.medico_alocacoes set estornado_em = now()
      where id = p_estorno and user_id = p_user_id and movimento_id = p_movimento_id
        and estornado_em is null returning demonstrativo_id into nota.id;
    if not found then return false; end if;
    update public.medico_demonstrativos d set
      recebido_alocado = coalesce((select sum(a.valor) from public.medico_alocacoes a
        where a.demonstrativo_id = d.id and a.estornado_em is null), 0),
      ultimo_credito_em = (select max((m.data at time zone 'America/Sao_Paulo')::date)
        from public.medico_alocacoes a join public.medico_movimentos m on m.id = a.movimento_id
        where a.demonstrativo_id = d.id and a.estornado_em is null)
      where d.user_id = p_user_id and d.id = nota.id;
    return true;
  end if;
  if jsonb_typeof(p_partes) is distinct from 'array' or
    jsonb_array_length(p_partes) not between 1 and 50 then
    raise exception 'alocacoes_invalidas' using errcode = 'P0001';
  end if;
  select coalesce(sum(valor), 0) into usado from public.medico_alocacoes
    where movimento_id = movimento.id and estornado_em is null;
  for parte in select * from jsonb_to_recordset(p_partes) as p(demonstrativo_id uuid, valor numeric) order by demonstrativo_id loop
    select * into nota from public.medico_demonstrativos
      where id = parte.demonstrativo_id and user_id = p_user_id and not exemplo for update;
    if not found or nota.nota_emitida_em is null
      or (nota.pago_em is not null and nota.valor_pago is null)
      or (movimento.data at time zone 'America/Sao_Paulo')::date < nota.nota_emitida_em
      or parte.valor is null or parte.valor <= 0 or round(parte.valor, 2) <> parte.valor
      or usado + parte.valor > movimento.valor
      or nota.recebido_alocado + coalesce(case when nota.pago_em is not null then nota.valor_pago end,0) + parte.valor > coalesce(nota.nota_liquido, nota.valor_total) then
      raise exception 'alocacao_incompativel_com_saldo' using errcode = 'P0001';
    end if;
    insert into public.medico_alocacoes(user_id, movimento_id, demonstrativo_id, valor, creditado_em)
      values (p_user_id, movimento.id, nota.id, parte.valor, (movimento.data at time zone 'America/Sao_Paulo')::date);
    update public.medico_demonstrativos set recebido_alocado = recebido_alocado + parte.valor,
      ultimo_credito_em = greatest(ultimo_credito_em, (movimento.data at time zone 'America/Sao_Paulo')::date)
      where id = nota.id;
    usado := usado + parte.valor;
  end loop;
  return true;
end;
$$;
revoke execute on function public.importar_extrato_medico(uuid,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.importar_extrato_medico(uuid,text,text,jsonb,jsonb) to service_role;

create function public.registrar_pagamento_manual_medico(
  p_user_id uuid, p_requisicao uuid, p_hospital uuid, p_nota uuid, p_data date, p_valor numeric,
  p_observacao text, p_anterior uuid, p_motivo text, p_confirmar_distinto boolean default false
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_movimento public.medico_movimentos%rowtype;
  v_nota public.medico_demonstrativos%rowtype;
  v_id uuid;
  v_alocacao uuid;
  v_obs text := trim(coalesce(p_observacao, ''));
  v_motivo text := trim(coalesce(p_motivo, ''));
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  if exists (select 1 from public.medico_reinicializacoes where user_id = p_user_id
    and status in ('preparando','backup_concluido','limpando_arquivos')) then
    raise exception 'reinicializacao_em_andamento' using errcode = 'P0001';
  end if;
  if p_nota is not null then
    if p_requisicao is null or p_data is null or p_data > (clock_timestamp() at time zone 'America/Sao_Paulo')::date
      or p_valor is null or p_valor <= 0 or p_valor >= 10^12 or round(p_valor, 2) <> p_valor or length(v_obs) > 500 then
      raise exception 'pagamento_invalido' using errcode = '22023';
    end if;
    select * into v_movimento from public.medico_movimentos
      where user_id=p_user_id and origem='manual_pagamento' and transacao_id=p_requisicao::text and sentido='entrada';
    if found then
      if (v_movimento.data at time zone 'America/Sao_Paulo')::date is distinct from p_data
        or v_movimento.valor is distinct from p_valor or v_movimento.descricao is distinct from v_obs
        or v_movimento.manual_substitui is distinct from p_anterior
        or not exists (select 1 from public.medico_alocacoes a join public.medico_demonstrativos d
          on d.id=a.demonstrativo_id and d.user_id=a.user_id
          where a.user_id=p_user_id and a.movimento_id=v_movimento.id and a.demonstrativo_id=p_nota and d.hospital_id=p_hospital) then
        raise exception 'requisicao_pagamento_reutilizada' using errcode = 'P0001';
      end if;
      return v_movimento.id;
    end if;
  end if;

  if p_anterior is not null then
    if length(v_motivo) not between 3 and 500 then
      raise exception 'motivo_estorno_invalido' using errcode = '22023';
    end if;
    select * into v_movimento from public.medico_movimentos
      where id=p_anterior and user_id=p_user_id and origem='manual_pagamento' and sentido='entrada' for update;
    if not found then raise exception 'movimento_indisponivel' using errcode = 'P0001'; end if;
    if v_movimento.manual_estornado_em is not null then
      if p_nota is null and v_movimento.manual_motivo_estorno = v_motivo then return p_anterior; end if;
      raise exception 'pagamento_manual_ja_estornado' using errcode = 'P0001';
    end if;
    select id into v_alocacao from public.medico_alocacoes
      where user_id=p_user_id and movimento_id=p_anterior and estornado_em is null;
    if not found then raise exception 'movimento_indisponivel' using errcode = 'P0001'; end if;
    perform set_config('medico.pagamento_manual', p_anterior::text, true);
    if not public.conciliar_movimento_medico(p_user_id,p_anterior,'[]'::jsonb,v_alocacao) then
      raise exception 'movimento_indisponivel' using errcode = 'P0001';
    end if;
    perform set_config('medico.pagamento_manual', '', true);
    update public.medico_movimentos set manual_estornado_em=clock_timestamp(), manual_motivo_estorno=v_motivo
      where id=p_anterior and user_id=p_user_id;
    if p_nota is null then return p_anterior; end if;
  end if;
  if p_nota is null then raise exception 'pagamento_invalido' using errcode = '22023'; end if;
  select * into v_nota from public.medico_demonstrativos
    where id=p_nota and user_id=p_user_id and hospital_id=p_hospital and tipo='hospital' and not exemplo
      and nota_emitida_em is not null and nullif(trim(nota_numero),'') is not null for update;
  if not found then raise exception 'nota_pagamento_indisponivel' using errcode = 'P0001'; end if;
  if p_confirmar_distinto is distinct from true and ((v_nota.pago_em = p_data and v_nota.valor_pago = p_valor)
    or exists (select 1 from public.medico_movimentos m where m.user_id=p_user_id and m.sentido='entrada'
    and m.manual_estornado_em is null and m.valor=p_valor
    and (m.data at time zone 'America/Sao_Paulo')::date=p_data)) then
    raise exception 'possivel_duplicidade_pagamento_manual' using errcode = 'P0001';
  end if;
  insert into public.medico_movimentos(user_id, origem, transacao_id, data, sentido, valor, forma, descricao, manual_substitui, manual_distinto_confirmado)
    values (p_user_id,'manual_pagamento',p_requisicao::text,p_data::timestamp at time zone 'America/Sao_Paulo',
      'entrada',p_valor,'Registro manual',v_obs,p_anterior,coalesce(p_confirmar_distinto,false)) returning id into v_id;
  perform set_config('medico.pagamento_manual', v_id::text, true);
  perform public.conciliar_movimento_medico(p_user_id,v_id,jsonb_build_array(jsonb_build_object('demonstrativo_id',p_nota,'valor',p_valor)));
  perform set_config('medico.pagamento_manual', '', true);
  return v_id;
end;
$$;
revoke execute on function public.registrar_pagamento_manual_medico(uuid,uuid,uuid,uuid,date,numeric,text,uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.registrar_pagamento_manual_medico(uuid,uuid,uuid,uuid,date,numeric,text,uuid,text,boolean) to service_role;

create or replace function public.autorizar_despacho_cobranca_medica(
  p_user_id uuid, p_id uuid, p_reserva uuid, p_destinatario text, p_saldo_centavos bigint
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_nota_id uuid;
  v_nota public.medico_demonstrativos%rowtype;
  v_fila public.medico_outbox%rowtype;
  v_hospital public.medico_hospitais%rowtype;
  v_saldo numeric;
  v_cancelar boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));
  select demonstrativo_id into v_nota_id from public.medico_outbox
    where id = p_id and user_id = p_user_id and acao in ('cobranca_pagamento','cobranca_divergencia');
  if not found then return false; end if;

  select * into v_nota from public.medico_demonstrativos
    where id = v_nota_id and user_id = p_user_id for no key update;
  if not found then return false; end if;
  select * into v_fila from public.medico_outbox where id = p_id and user_id = p_user_id
    and status = 'processando' and reserva_token = p_reserva and despacho_em is null for update;
  if not found then return false; end if;

  select * into v_hospital from public.medico_hospitais
    where id = v_nota.hospital_id and user_id = p_user_id;
  v_cancelar := v_nota.contestacao_aberta or (v_nota.pago_em is not null and v_nota.valor_pago is null)
    or coalesce(v_nota.nota_liquido, v_nota.valor_total) <= v_nota.recebido_alocado + coalesce(v_nota.valor_pago,0);
  if v_fila.acao = 'cobranca_pagamento' then
    v_saldo := public.saldo_cobravel_medico(p_user_id, v_nota_id);
  end if;

  if v_cancelar or v_nota.exemplo or v_nota.tipo <> 'hospital' or v_hospital.id is null
    or v_hospital.exemplo or not v_hospital.cobrar_auto or v_fila.rodada > v_hospital.cobrar_limite
    or nullif(p_destinatario,'') is null or p_destinatario is distinct from lower(trim(coalesce(
        nullif(v_hospital.email_cobrancas,''), nullif(v_hospital.email_financeiro,''), v_hospital.email)))
    or not exists (select 1 from public.medico_automacao_config
      where user_id = p_user_id and estado = 'ativa')
    or (v_fila.acao = 'cobranca_pagamento' and (
      v_saldo is null or p_saldo_centavos is null or round(v_saldo * 100) <> p_saldo_centavos))
  then
    update public.medico_outbox set status = case when v_cancelar then 'cancelado' else 'pendente' end,
      iniciado_em = null, reserva_token = null, tentativas = greatest(tentativas - 1, 0), proxima_em = now()
      where id = p_id and user_id = p_user_id;
    return false;
  end if;

  update public.medico_outbox set despacho_em = clock_timestamp(), destinatario = p_destinatario
    where id = p_id and user_id = p_user_id;
  return true;
end;
$$;
